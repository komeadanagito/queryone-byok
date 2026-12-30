//! Serializes account changes across desktop processes and atomically replaces private files.
use super::{Entry, Failure, Result};
use std::{
    fs::{self, File},
    io::{ErrorKind, Read, Write},
    path::Path,
};

pub(super) fn private_dir(path: &Path) -> Result<()> {
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)?;
    Ok(())
}

pub(super) fn lock(path: &Path) -> Result<File> {
    private_dir(path.parent().ok_or(Failure::Storage)?)?;
    let file = File::options()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(path)?;
    file.try_lock().map_err(|_| Failure::Busy)?;
    Ok(file)
}

const MAX_FILE: u64 = 32 * 1024 * 1024;

pub(super) fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err(Failure::Storage),
    };
    // Replacing a symlink would disconnect the CLI from the user's actual profile.
    if !metadata.is_file() || metadata.len() > MAX_FILE {
        return Err(Failure::Storage);
    }
    let mut data = Vec::new();
    File::open(path)?
        .take(MAX_FILE + 1)
        .read_to_end(&mut data)?;
    if data.len() > MAX_FILE as usize {
        return Err(Failure::Storage);
    }
    Ok(Some(data))
}

pub(super) fn replace(path: &Path, bytes: &[u8]) -> Result<()> {
    if bytes.len() > MAX_FILE as usize {
        return Err(Failure::Storage);
    }
    let parent = path.parent().ok_or(Failure::Storage)?;
    private_dir(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|_| Failure::Storage)?;
    #[cfg(unix)]
    File::open(parent)?.sync_all()?;
    Ok(())
}

pub(super) fn load(path: &Path) -> Result<Vec<Entry>> {
    let Some(bytes) = read(path)? else {
        return Ok(vec![]);
    };
    #[cfg(windows)]
    let bytes = dpapi(&bytes, false)?;
    serde_json::from_slice(&bytes).map_err(|_| Failure::Vault)
}

pub(super) fn save(path: &Path, entries: &[Entry]) -> Result<()> {
    let bytes = serde_json::to_vec(entries).map_err(|_| Failure::Vault)?;
    #[cfg(windows)]
    let bytes = dpapi(&bytes, true)?;
    replace(path, &bytes)
}

#[cfg(windows)]
fn dpapi(input: &[u8], protect: bool) -> Result<Vec<u8>> {
    use std::ptr::{null, null_mut};
    use windows_sys::Win32::{
        Foundation::LocalFree,
        Security::Cryptography::{
            CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
        },
    };
    let source = CRYPT_INTEGER_BLOB {
        cbData: input.len().try_into().map_err(|_| Failure::Vault)?,
        pbData: input.as_ptr().cast_mut(),
    };
    let mut target = CRYPT_INTEGER_BLOB::default();
    // SAFETY: DPAPI reads the borrowed buffer synchronously. Its output belongs to
    // LocalAlloc, is copied before release, and is scoped to the current Windows user.
    unsafe {
        let ok = if protect {
            CryptProtectData(
                &source,
                null(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut target,
            )
        } else {
            CryptUnprotectData(
                &source,
                null_mut(),
                null(),
                null(),
                null(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut target,
            )
        };
        if ok == 0 || target.pbData.is_null() {
            return Err(Failure::Vault);
        }
        let output = std::slice::from_raw_parts(target.pbData, target.cbData as usize).to_vec();
        LocalFree(target.pbData.cast());
        Ok(output)
    }
}
