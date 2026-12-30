//! Creates, renames and recycles individual entries within a local IDE project.
use std::{
    fs,
    io::{self, Error, ErrorKind, Write},
    path::{Path, PathBuf},
};

#[cfg(test)]
mod tests;

fn check_name(name: &str) -> io::Result<()> {
    let invalid = || Error::new(ErrorKind::InvalidInput, "invalid project entry name");
    if matches!(name, "" | "." | "..")
        || name.eq_ignore_ascii_case(".git")
        || name.contains(['/', '\\', ':', '\0', '\r', '\n'])
    {
        return Err(invalid());
    }
    #[cfg(windows)]
    {
        let base = name
            .split('.')
            .next()
            .unwrap()
            .trim_end()
            .to_ascii_uppercase();
        if name.ends_with(['.', ' '])
            || name.contains(['<', '>', '"', '|', '?', '*'])
            || name.chars().any(|c| c.is_ascii_control())
            || matches!(
                base.as_str(),
                "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
            )
            || base
                .strip_prefix("COM")
                .or_else(|| base.strip_prefix("LPT"))
                .is_some_and(|n| {
                    matches!(
                        n,
                        "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"
                    )
                })
        {
            return Err(invalid());
        }
    }
    Ok(())
}

fn entry_path(root: &Path, folder: &str, name: &str) -> io::Result<PathBuf> {
    check_name(name)?;
    if !root.is_absolute() {
        return Err(Error::other("project root must be an absolute directory"));
    }
    let mut parent = root.canonicalize()?;
    if !folder.is_empty() {
        for part in folder.split('/') {
            check_name(part)?;
            parent.push(part);
        }
        // A tree row must not turn into an alias of a different folder through a link or junction.
        if parent.canonicalize()? != parent {
            return Err(Error::other("project directory is a link or alias"));
        }
    }
    if !parent.is_dir() {
        return Err(Error::other("project entry requires an existing directory"));
    }
    Ok(parent.join(name))
}

fn existing_entry(root: &Path, path: &str, directory: bool) -> io::Result<PathBuf> {
    let (folder, name) = path.rsplit_once('/').unwrap_or(("", path));
    if path.starts_with('/') {
        return Err(Error::other("project entry must be relative"));
    }
    let entry = entry_path(root, folder, name)?;
    let meta = entry.symlink_metadata()?;
    let expected = if directory {
        meta.is_dir()
    } else {
        meta.is_file()
    };
    if !expected || entry.canonicalize()? != entry {
        return Err(Error::other(
            "project entry changed type or points elsewhere",
        ));
    }
    Ok(entry)
}

fn create_entry(root: &Path, folder: &str, name: &str, contents: Option<&str>) -> io::Result<()> {
    let path = entry_path(root, folder, name)?;
    match contents {
        None => fs::create_dir(path),
        Some("") => fs::File::create_new(path).map(drop),
        Some(text) => {
            // Publish the complete template without racing a second creator or truncating its file.
            let mut pending = tempfile::NamedTempFile::new_in(path.parent().unwrap())?;
            pending.write_all(text.as_bytes())?;
            pending
                .persist_noclobber(path)
                .map(drop)
                .map_err(|e| e.error)
        }
    }
}

fn rename_entry(root: &Path, path: &str, name: &str, directory: bool) -> io::Result<()> {
    check_name(name)?;
    let source = existing_entry(root, path, directory)?;
    let destination = source.with_file_name(name);
    // Checking for existence before std::fs::rename would still overwrite a racing creation.
    rename_exclusive(&source, &destination)
}

#[cfg(windows)]
fn rename_exclusive(source: &Path, destination: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::MoveFileW;
    let wide = |path: &Path| {
        path.as_os_str()
            .encode_wide()
            .chain([0])
            .collect::<Vec<_>>()
    };
    let (from, to) = (wide(source), wide(destination));
    // SAFETY: both paths are NUL-terminated buffers retained throughout the call.
    if unsafe { MoveFileW(from.as_ptr(), to.as_ptr()) } == 0 {
        return Err(Error::last_os_error());
    }
    Ok(())
}

#[cfg(any(target_os = "macos", target_os = "linux"))]
fn rename_exclusive(source: &Path, destination: &Path) -> io::Result<()> {
    use rustix::fs::{renameat_with, RenameFlags, CWD};
    renameat_with(CWD, source, CWD, destination, RenameFlags::NOREPLACE)?;
    Ok(())
}

async fn run(operation: impl FnOnce() -> io::Result<()> + Send + 'static) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(operation)
        .await
        .map_err(|e| e.to_string())?
        .map_err(|error| match error.kind() {
            ErrorKind::AlreadyExists => "project entry already exists".to_owned(),
            ErrorKind::InvalidInput => "invalid project entry name".to_owned(),
            _ => error.to_string(),
        })
}

#[tauri::command]
pub async fn workspace_create(
    root: String,
    folder: String,
    name: String,
    contents: Option<String>,
) -> Result<(), String> {
    run(move || create_entry(Path::new(&root), &folder, &name, contents.as_deref())).await
}

#[tauri::command]
pub async fn workspace_rename(
    root: String,
    path: String,
    name: String,
    directory: bool,
) -> Result<(), String> {
    run(move || rename_entry(Path::new(&root), &path, &name, directory)).await
}

#[tauri::command]
pub async fn workspace_delete(root: String, path: String, directory: bool) -> Result<(), String> {
    run(move || {
        let entry = existing_entry(Path::new(&root), &path, directory)?;
        trash2::delete(entry).map_err(Error::other)
    })
    .await
}
