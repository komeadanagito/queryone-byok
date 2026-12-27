//! Resolves the configured Antigravity CLI for gateway and remote ACP sessions.
use std::path::PathBuf;

use crate::local_app::cli_tools::{find_agy_executable, is_executable_file};
use crate::{Error, Result};

pub(crate) fn locate(custom: Option<&str>) -> Result<PathBuf> {
    if let Some(custom) = custom.map(str::trim).filter(|value| !value.is_empty()) {
        let path = std::path::absolute(custom)?;
        if !is_executable_file(&path) {
            return Err(Error::Config(format!(
                "Configured Antigravity CLI is missing or not executable: {custom}"
            )));
        }
        return Ok(path);
    }
    find_agy_executable().ok_or_else(|| {
        Error::Config(
            "cannot find the Antigravity CLI: install agy or set its path in the channel settings"
                .into(),
        )
    })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[test]
    fn configured_antigravity_must_be_executable_before_starting_acp() {
        use std::os::unix::fs::PermissionsExt;
        let root = tempfile::tempdir().unwrap();
        let path = root.path().join("custom agy");
        std::fs::write(&path, "#!/bin/sh\n").unwrap();
        assert!(locate(path.to_str()).is_err());
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(locate(path.to_str()).unwrap(), path);
        std::fs::remove_file(&path).unwrap();
        assert!(locate(path.to_str()).is_err());
    }
}
