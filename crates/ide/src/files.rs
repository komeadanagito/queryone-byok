//! Restricts editor requests to bounded UTF-8 files in one local project.
use std::fs::{self, File};
use std::io::Read;
use std::path::{Component, Path, PathBuf};

pub(crate) const MAX_TEXT_BYTES: usize = 4 * 1024 * 1024;
pub(crate) fn generated(name: &str) -> bool {
    matches!(
        name,
        ".git"
            | ".svn"
            | ".hg"
            | "target"
            | "node_modules"
            | "__pycache__"
            | ".venv"
            | ".idea"
            | ".cache"
            | "dist"
            | ".next"
    )
}

#[derive(Clone, Debug)]
pub struct Project {
    pub(crate) root: PathBuf,
}

impl Project {
    pub fn open(root: impl AsRef<Path>) -> Result<Self, String> {
        let root = root.as_ref();
        if !root.is_absolute() || !root.is_dir() {
            return Err("IDE project requires an absolute directory".into());
        }
        let root = dunce::canonicalize(root).map_err(|e| format!("Open project: {e}"))?;
        Ok(Self { root })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub(crate) fn directory(&self, name: Option<&str>) -> Result<Self, String> {
        let root = match name {
            None | Some("") | Some(".") => return Ok(self.clone()),
            Some(path) => self.resolve(path)?,
        };
        if !root.is_dir() {
            return Err("The working directory must be a project folder".into());
        }
        Ok(Self { root })
    }

    pub(crate) fn resolve(&self, name: &str) -> Result<PathBuf, String> {
        let invalid = || format!("Path outside the open project: {name}");
        if name.is_empty()
            || name.contains([':', '\\', '\0'])
            || Path::new(name)
                .components()
                .any(|part| !matches!(part, Component::Normal(_)))
        {
            return Err(invalid());
        }
        let path =
            dunce::canonicalize(self.root.join(name)).map_err(|e| format!("Open {name}: {e}"))?;
        if !path.starts_with(&self.root) {
            return Err(invalid());
        }
        Ok(path)
    }

    pub fn read(&self, path: &str) -> Result<String, String> {
        read_text(&self.resolve(path)?).map_err(|e| format!("Read {path}: {e}"))
    }
}

pub(crate) fn read_text(path: &Path) -> Result<String, String> {
    let meta = fs::symlink_metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() || meta.len() > MAX_TEXT_BYTES as u64 {
        return Err("Only text files up to 4 MiB can be opened".into());
    }
    let mut text = String::new();
    File::open(path)
        .and_then(|file| {
            file.take(MAX_TEXT_BYTES as u64 + 1)
                .read_to_string(&mut text)
        })
        .map_err(|e| e.to_string())?;
    if text.len() > MAX_TEXT_BYTES || text.contains('\0') {
        return Err("Not a supported text file".into());
    }
    Ok(text)
}
