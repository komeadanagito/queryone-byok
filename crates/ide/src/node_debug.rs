//! Installs the pinned upstream standalone JavaScript debug adapter into a private tool directory.
use flate2::read::GzDecoder;
use sha2::{Digest, Sha256};
use std::{
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

const ARCHIVE: &str = "https://github.com/microsoft/vscode-js-debug/releases/download/\
    v1.151.0/js-debug-dap-v1.151.0.tar.gz";
const SHA256: &str = "e106f4b93e28240a6d02587709c9b243b866f0fa4a2db3fc44d6e7f69bef27d4";
const ENTRY: &str = "js-debug/src/dapDebugServer.js";

fn unpack(home: &Path, body: &[u8]) -> Result<(), String> {
    if format!("{:x}", Sha256::digest(body)) != SHA256 {
        return Err("JavaScript debugger archive failed SHA-256 verification".into());
    }
    let stage = tempfile::Builder::new()
        .prefix("js-debug-")
        .tempdir_in(home)
        .map_err(|e| e.to_string())?;
    let mut archive = tar::Archive::new(GzDecoder::new(body));
    archive
        .unpack(stage.path())
        .map_err(|e| format!("Extract JavaScript debugger: {e}"))?;
    if !stage.path().join(ENTRY).is_file() {
        return Err(format!(
            "JavaScript debugger package does not contain {ENTRY}"
        ));
    }
    std::fs::rename(stage.path().join("js-debug"), home.join("js-debug"))
        .map_err(|e| format!("Install JavaScript debugger: {e}"))
}

async fn download(home: PathBuf) -> Result<(), String> {
    if home.join(ENTRY).is_file() {
        return Ok(());
    }
    std::fs::create_dir_all(&home).map_err(|e| e.to_string())?;
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(120))
        .user_agent("QueryOne-IDE")
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client
        .get(ARCHIVE)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| format!("Download JavaScript debugger: {e}"))?;
    let mut bytes = Vec::new();
    while let Some(part) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + part.len() > 4 * 1024 * 1024 {
            return Err("JavaScript debugger download exceeds 4 MiB".into());
        }
        bytes.extend_from_slice(&part);
    }
    tokio::task::spawn_blocking(move || unpack(&home, &bytes))
        .await
        .map_err(|e| e.to_string())?
}

pub async fn install(home: PathBuf, stop: CancellationToken) -> Result<(), String> {
    tokio::select! {
        _=stop.cancelled()=>Err("Installation cancelled".into()),
        result=download(home)=>result,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_corrupt_archive_is_never_installed() {
        let home = tempfile::tempdir().unwrap();
        assert!(super::unpack(home.path(), b"truncated download")
            .unwrap_err()
            .contains("SHA-256"));
        assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 0);
    }
}
