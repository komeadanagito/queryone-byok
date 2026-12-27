//! Checks GitHub Releases and installs in-app desktop updates with resumable HTTP Range downloads.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::ExitCode;

#[cfg(any(target_os = "windows", test))]
use std::io::{Cursor, Read};
#[cfg(any(target_os = "windows", target_os = "macos", test))]
use std::path::Path;
#[cfg(any(target_os = "windows", target_os = "macos"))]
use std::{
    fs::{self, OpenOptions},
    io::Write,
    process::Command,
};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
#[cfg(any(target_os = "windows", target_os = "macos", test))]
use tokio::io::AsyncWriteExt;

#[cfg(target_os = "windows")]
mod replacement;

const PORTABLE_UPDATE_ENDPOINT: &str =
    "https://github.com/komeadanagito/queryone-byok/releases/latest/download/portable-latest.json";
const RELEASES_BASE_URL: &str = "https://github.com/komeadanagito/queryone-byok/releases/tag";
#[cfg(any(target_os = "windows", test))]
const WINDOWS_PAYLOAD_NAME: &str = "queryone-byok-desktop.exe";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PortableUpdateInfo {
    version: String,
    release_url: String,
    notes: Option<String>,
    can_install_in_app: bool,
}

pub fn run_replacement_if_requested() -> Option<ExitCode> {
    #[cfg(target_os = "windows")]
    {
        match replacement::request_from_args() {
            Ok(Some(request)) => return Some(replacement::run(request)),
            Ok(None) => {}
            Err(error) => {
                eprintln!("invalid portable update replacement request: {error}");
                return Some(ExitCode::FAILURE);
            }
        }
    }
    None
}

pub(crate) fn signal_ready_if_requested() -> std::io::Result<()> {
    #[cfg(target_os = "windows")]
    if let Some(path) = replacement::ready_marker_from_args() {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::write(path, b"ready")?;
    }
    Ok(())
}

/// Checks the latest GitHub Release metadata without downloading any installer
/// or archive payload, so every desktop platform can notify users of updates.
#[tauri::command]
pub(crate) async fn check_portable_update(
    app: AppHandle,
) -> Result<Option<PortableUpdateInfo>, String> {
    let update = latest_update(&app).await?;
    Ok(update.map(|update| PortableUpdateInfo {
        can_install_in_app: can_install_update_in_app(&update),
        version: update.version,
        release_url: update.release_url,
        notes: update.notes,
    }))
}

fn can_install_update_in_app(update: &ResolvedPortableUpdate) -> bool {
    if cfg!(target_os = "windows") {
        update.windows_url.is_some()
    } else if cfg!(target_os = "macos") {
        update.macos_url.is_some() && current_macos_app_bundle().is_some()
    } else {
        false
    }
}

#[tauri::command]
pub(crate) async fn install_portable_update(
    app: AppHandle,
    expected_version: String,
) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let update = latest_update(&app)
            .await?
            .ok_or_else(|| "the selected update is no longer available".to_string())?;
        if update.version != expected_version {
            return Err(format!(
                "available update changed from {expected_version} to {}",
                update.version
            ));
        }
        let download_url = update
            .windows_url
            .ok_or_else(|| "update manifest does not include windows-x86_64".to_string())?;

        let target = std::env::current_exe()
            .map_err(|error| format!("failed to locate the running executable: {error}"))?;
        ensure_target_writable(&target)
            .map_err(|error| format!("the application directory is not writable: {error}"))?;

        let client = update_download_http_client()?;
        let safe_version = sanitize_version_for_filename(&update.version);
        let zip_path =
            std::env::temp_dir().join(format!("queryone-byok-update-{safe_version}.zip"));
        download_to_file_resumable(&client, &download_url, &zip_path).await?;
        let bytes = tokio::fs::read(&zip_path).await.map_err(|error| {
            format!(
                "failed to read downloaded update archive {}: {error}",
                zip_path.display()
            )
        })?;
        let _ = tokio::fs::remove_file(&zip_path).await;
        let payload = extract_windows_payload(&bytes)
            .map_err(|error| format!("invalid Windows update archive: {error}"))?;
        let staged = stage_payload(&target, &payload)
            .map_err(|error| format!("failed to stage the update: {error}"))?;

        let handshake = staged.with_extension("started");
        let _ = fs::remove_file(&handshake);
        let mut replacement = Command::new(&staged)
            .arg("--apply-portable-update")
            .arg("--update-target")
            .arg(&target)
            .arg("--update-wait-pid")
            .arg(std::process::id().to_string())
            .arg("--update-handshake")
            .arg(&handshake)
            .spawn()
            .map_err(|error| format!("failed to start the update replacement process: {error}"))?;
        wait_for_replacement_start(&mut replacement, &handshake).await?;

        app.exit(0);
        Ok(())
    }
    #[cfg(target_os = "macos")]
    {
        let update = latest_update(&app)
            .await?
            .ok_or_else(|| "the selected update is no longer available".to_string())?;
        if update.version != expected_version {
            return Err(format!(
                "available update changed from {expected_version} to {}",
                update.version
            ));
        }
        let download_url = update
            .macos_url
            .ok_or_else(|| format!("update manifest does not include {}", macos_platform_key()))?;
        let target_app = current_macos_app_bundle()
            .ok_or_else(|| "current executable is not running inside a .app bundle".to_string())?;
        ensure_target_writable(&target_app)
            .map_err(|error| format!("the application directory is not writable: {error}"))?;

        let client = update_download_http_client()?;
        let pid = std::process::id();
        let safe_version = sanitize_version_for_filename(&update.version);
        let dmg_path =
            std::env::temp_dir().join(format!("queryone-byok-update-{safe_version}.dmg"));
        let mount_dir =
            std::env::temp_dir().join(format!("queryone-byok-mount-{safe_version}-{pid}"));
        download_to_file_resumable(&client, &download_url, &dmg_path).await?;

        spawn_macos_dmg_updater(&dmg_path, &mount_dir, &target_app, pid).inspect_err(|_| {
            let _ = fs::remove_file(&dmg_path);
        })?;

        app.exit(0);
        Ok(())
    }
    #[cfg(not(any(target_os = "windows", target_os = "macos")))]
    {
        let _ = (app, expected_version);
        Err("in-app updates are only supported on Windows and macOS".into())
    }
}

#[derive(Deserialize)]
struct PortableManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    platforms: HashMap<String, PortablePlatform>,
}

#[derive(Deserialize)]
struct PortablePlatform {
    url: String,
}

struct ResolvedPortableUpdate {
    version: String,
    release_url: String,
    notes: Option<String>,
    windows_url: Option<String>,
    macos_url: Option<String>,
}

fn update_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(concat!("queryone-byok-desktop/", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|error| format!("failed to build update HTTP client: {error}"))
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn update_download_http_client() -> Result<reqwest::Client, String> {
    // Large installers routinely exceed the 60s total timeout used for manifest checks;
    // connect and idle read timeouts let slow links finish while stalled transfers abort
    // and leave the .part file intact for resume.
    reqwest::Client::builder()
        .user_agent(concat!("queryone-byok-desktop/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(std::time::Duration::from_secs(30))
        .read_timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|error| format!("failed to build update download HTTP client: {error}"))
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn sanitize_version_for_filename(version: &str) -> String {
    version
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .collect()
}

fn release_page_url(version: &str) -> String {
    let clean = version.trim().trim_start_matches('v');
    format!("{RELEASES_BASE_URL}/v{clean}")
}

fn macos_platform_key() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "darwin-aarch64"
    } else {
        "darwin-x86_64"
    }
}

fn current_macos_app_bundle() -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let exe = std::env::current_exe().ok()?;
        macos_app_bundle_from_exe(&exe)
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

#[cfg(any(target_os = "macos", test))]
fn macos_app_bundle_from_exe(exe: &Path) -> Option<PathBuf> {
    let contents = exe.parent()?.parent()?;
    if contents.file_name()?.to_str()? != "Contents" {
        return None;
    }
    let app = contents.parent()?;
    if app.extension()?.to_str()? != "app" {
        return None;
    }
    Some(app.to_path_buf())
}

#[cfg(target_os = "macos")]
fn spawn_macos_dmg_updater(
    dmg_path: &Path,
    mount_dir: &Path,
    target_app: &Path,
    wait_pid: u32,
) -> Result<(), String> {
    let parent = target_app
        .parent()
        .ok_or_else(|| "target .app bundle has no parent directory".to_string())?;
    let app_name = target_app
        .file_name()
        .ok_or_else(|| "target .app bundle has no file name".to_string())?;
    let staged_app = parent.join(format!(".{}.update-{wait_pid}", app_name.to_string_lossy()));
    let backup_app = parent.join(format!(".{}.backup-{wait_pid}", app_name.to_string_lossy()));
    let script = r#"
set -eu
DMG="$1"
MOUNT_DIR="$2"
TARGET_APP="$3"
STAGED_APP="$4"
BACKUP_APP="$5"
WAIT_PID="$6"

cleanup() {
  hdiutil detach "$MOUNT_DIR" -quiet >/dev/null 2>&1 || hdiutil detach "$MOUNT_DIR" -force -quiet >/dev/null 2>&1 || true
  rm -rf "$MOUNT_DIR" "$DMG" "$STAGED_APP"
}
trap cleanup EXIT

while kill -0 "$WAIT_PID" >/dev/null 2>&1; do
  sleep 0.1
done

mkdir -p "$MOUNT_DIR"
hdiutil attach -nobrowse -readonly -mountpoint "$MOUNT_DIR" "$DMG" >/dev/null

SRC_APP=$(find "$MOUNT_DIR" -maxdepth 1 -name '*.app' -print -quit)
if [ -z "$SRC_APP" ]; then
  exit 1
fi

rm -rf "$STAGED_APP" "$BACKUP_APP"
ditto "$SRC_APP" "$STAGED_APP"
xattr -cr "$STAGED_APP" >/dev/null 2>&1 || true

mv "$TARGET_APP" "$BACKUP_APP"
if ! mv "$STAGED_APP" "$TARGET_APP"; then
  mv "$BACKUP_APP" "$TARGET_APP" || true
  exit 1
fi
rm -rf "$BACKUP_APP"
open "$TARGET_APP"
"#;
    Command::new("/bin/sh")
        .arg("-c")
        .arg(script)
        .arg("queryone-byok-updater")
        .arg(dmg_path)
        .arg(mount_dir)
        .arg(target_app)
        .arg(staged_app)
        .arg(backup_app)
        .arg(wait_pid.to_string())
        .spawn()
        .map_err(|error| format!("failed to launch macOS update helper: {error}"))?;
    Ok(())
}

fn resolve_manifest_update(
    current: &str,
    manifest: PortableManifest,
) -> Option<ResolvedPortableUpdate> {
    if !is_newer_version(current, &manifest.version) {
        return None;
    }
    let clean_version = manifest.version.trim().trim_start_matches('v').to_string();
    let notes = manifest
        .notes
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let windows_url = manifest
        .platforms
        .get("windows-x86_64")
        .map(|platform| platform.url.clone())
        .filter(|url| !url.trim().is_empty());
    let macos_url = manifest
        .platforms
        .get(macos_platform_key())
        .map(|platform| platform.url.clone())
        .filter(|url| !url.trim().is_empty());

    Some(ResolvedPortableUpdate {
        release_url: release_page_url(&clean_version),
        version: clean_version,
        notes,
        windows_url,
        macos_url,
    })
}

async fn fetch_manifest(client: &reqwest::Client, url: &str) -> Result<PortableManifest, String> {
    let mut retries = 0;
    loop {
        let result = async {
            client
                .get(url)
                .send()
                .await?
                .error_for_status()?
                .json::<PortableManifest>()
                .await
        }
        .await;
        match result {
            Ok(manifest) => return Ok(manifest),
            Err(error)
                if (error.is_timeout()
                    || error.is_connect()
                    || error.is_body()
                    || error.status().is_some_and(transient_status))
                    && retry_transfer(&mut retries).await =>
            {
                continue
            }
            Err(error) => return Err(format!("failed to check update manifest: {error}")),
        }
    }
}

fn transient_status(status: reqwest::StatusCode) -> bool {
    status.is_server_error() || matches!(status.as_u16(), 408 | 429)
}

async fn latest_update(app: &AppHandle) -> Result<Option<ResolvedPortableUpdate>, String> {
    let manifest = fetch_manifest(&update_http_client()?, PORTABLE_UPDATE_ENDPOINT).await?;
    let current = app.package_info().version.to_string();
    Ok(resolve_manifest_update(&current, manifest))
}

#[cfg(any(target_os = "windows", target_os = "macos", test))]
fn part_path(dest_path: &Path) -> PathBuf {
    let mut name = dest_path.as_os_str().to_os_string();
    name.push(".part");
    PathBuf::from(name)
}

#[cfg(any(target_os = "windows", target_os = "macos", test))]
async fn remove_file_if_exists(path: &Path) -> std::io::Result<()> {
    match tokio::fs::remove_file(path).await {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[cfg(any(target_os = "windows", target_os = "macos", test))]
fn validate_content_range_start(
    headers: &reqwest::header::HeaderMap,
    expected_offset: u64,
    url: &str,
) -> Result<(), String> {
    let Some(raw) = headers.get(reqwest::header::CONTENT_RANGE) else {
        return Ok(());
    };
    let value = raw
        .to_str()
        .map_err(|_| format!("invalid Content-Range header in 206 response from {url}"))?;
    let start = value
        .trim()
        .strip_prefix("bytes ")
        .and_then(|rest| rest.split_once('-'))
        .and_then(|(start, _)| start.parse::<u64>().ok())
        .ok_or_else(|| {
            format!("malformed Content-Range header '{value}' in 206 response from {url}")
        })?;
    if start != expected_offset {
        return Err(format!(
            "Content-Range start {start} does not match requested offset {expected_offset} for {url}"
        ));
    }
    Ok(())
}

async fn retry_transfer(retries: &mut u32) -> bool {
    if *retries >= 3 {
        return false;
    }
    tokio::time::sleep(std::time::Duration::from_millis(500 << *retries)).await;
    *retries += 1;
    true
}

#[cfg(any(target_os = "windows", target_os = "macos", test))]
async fn download_to_file_resumable(
    client: &reqwest::Client,
    url: &str,
    dest_path: &Path,
) -> Result<(), String> {
    let part = part_path(dest_path);
    if let Some(parent) = dest_path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        tokio::fs::create_dir_all(parent).await.map_err(|error| {
            format!(
                "failed to prepare update directory {}: {error}",
                parent.display()
            )
        })?;
    }

    let mut retries = 0;
    let mut retried_after_416 = false;
    'transfer: loop {
        let offset = match tokio::fs::metadata(&part).await {
            Ok(meta) => meta.len(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => 0,
            Err(e) => {
                return Err(format!(
                    "failed to inspect partial update {}: {e}",
                    part.display()
                ))
            }
        };
        let mut request = client.get(url);
        if offset > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={offset}-"));
        }

        let mut response = match request.send().await {
            Ok(response) => response,
            Err(e)
                if (e.is_connect() || e.is_timeout() || e.is_request())
                    && retry_transfer(&mut retries).await =>
            {
                continue
            }
            Err(e) => return Err(format!("failed to download update from {url}: {e}")),
        };
        let append = match response.status() {
            reqwest::StatusCode::PARTIAL_CONTENT if offset > 0 => {
                validate_content_range_start(response.headers(), offset, url)?;
                true
            }
            reqwest::StatusCode::OK => false,
            reqwest::StatusCode::RANGE_NOT_SATISFIABLE if offset > 0 && !retried_after_416 => {
                remove_file_if_exists(&part).await.map_err(|e| {
                    format!(
                        "failed to remove stale partial update {}: {e}",
                        part.display()
                    )
                })?;
                retried_after_416 = true;
                continue;
            }
            status if transient_status(status) && retry_transfer(&mut retries).await => continue,
            status => {
                return Err(format!(
                    "failed to download update from {url}: unexpected HTTP status {status}"
                ))
            }
        };
        let mut file = tokio::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(append)
            .truncate(!append)
            .open(&part)
            .await
            .map_err(|e| format!("failed to open partial update {}: {e}", part.display()))?;
        loop {
            match response.chunk().await {
                Ok(Some(chunk)) => file.write_all(&chunk).await.map_err(|e| {
                    format!("failed to write partial update {}: {e}", part.display())
                })?,
                result => {
                    // The next Range request must start after all buffered writes have landed.
                    file.flush().await.map_err(|e| {
                        format!("failed to flush partial update {}: {e}", part.display())
                    })?;
                    drop(file);
                    if let Err(e) = result {
                        if retry_transfer(&mut retries).await {
                            continue 'transfer;
                        }
                        return Err(format!("failed to read update payload from {url}: {e}"));
                    }
                    break 'transfer;
                }
            }
        }
    }

    tokio::fs::rename(&part, dest_path).await.map_err(|error| {
        format!(
            "failed to move completed update {} to {}: {error}",
            part.display(),
            dest_path.display()
        )
    })
}

fn is_newer_version(current: &str, candidate: &str) -> bool {
    let Some(current) = parse_semver(current) else {
        return false;
    };
    let Some(candidate) = parse_semver(candidate) else {
        return false;
    };
    match candidate.0.cmp(&current.0) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Less => false,
        // A release without prerelease tags is newer than a prerelease of the same core version.
        std::cmp::Ordering::Equal => match (&current.1, &candidate.1) {
            (Some(cur_pre), None) => {
                let _ = cur_pre;
                true
            }
            (None, Some(_)) => false,
            (None, None) => false,
            (Some(cur_pre), Some(cand_pre)) => cand_pre > cur_pre,
        },
    }
}

fn parse_semver(raw: &str) -> Option<((u64, u64, u64), Option<String>)> {
    let trimmed = raw.trim().strip_prefix('v').unwrap_or(raw.trim());
    let (core, pre) = match trimmed.split_once('-') {
        Some((core, pre)) => (core, Some(pre.to_string())),
        None => (trimmed, None),
    };
    let mut parts = core.split('.');
    let major = parts.next()?.parse().ok()?;
    let minor = parts.next()?.parse().ok()?;
    let patch = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some(((major, minor, patch), pre))
}

#[cfg(target_os = "windows")]
async fn wait_for_replacement_start(
    child: &mut std::process::Child,
    handshake: &Path,
) -> Result<(), String> {
    let wait = async {
        loop {
            if handshake.is_file() {
                return Ok(());
            }
            if let Some(status) = child
                .try_wait()
                .map_err(|error| format!("failed to inspect replacement process: {error}"))?
            {
                return Err(format!(
                    "update replacement process exited before it was ready: {status}"
                ));
            }
            tokio::time::sleep(std::time::Duration::from_millis(50)).await;
        }
    };
    let result = match tokio::time::timeout(std::time::Duration::from_secs(5), wait).await {
        Ok(result) => result,
        Err(_) => {
            let _ = child.kill();
            let _ = child.wait();
            return Err("update replacement process did not become ready".into());
        }
    };
    if result.is_err() {
        let _ = child.kill();
        let _ = child.wait();
    }
    result
}

#[cfg(any(target_os = "windows", target_os = "macos"))]
fn ensure_target_writable(target: &Path) -> std::io::Result<()> {
    let parent = target
        .parent()
        .ok_or_else(|| std::io::Error::other("application executable has no parent directory"))?;
    let probe = parent.join(format!(
        ".queryone-byok-update-write-test-{}",
        std::process::id()
    ));
    let mut file = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)?;
    file.write_all(b"test")?;
    drop(file);
    fs::remove_file(probe)
}

#[cfg(any(target_os = "windows", test))]
fn extract_windows_payload(bytes: &[u8]) -> Result<Vec<u8>, String> {
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes))
        .map_err(|error| format!("failed to open ZIP: {error}"))?;
    if archive.len() != 1 {
        return Err("archive must contain exactly one file".into());
    }
    let mut entry = archive
        .by_index(0)
        .map_err(|error| format!("failed to read ZIP entry: {error}"))?;
    let name = Path::new(entry.name())
        .file_name()
        .and_then(|name| name.to_str())
        .ok_or_else(|| "archive entry has an invalid file name".to_string())?;
    if name != WINDOWS_PAYLOAD_NAME || entry.is_dir() {
        return Err(format!(
            "expected {WINDOWS_PAYLOAD_NAME}, found {}",
            entry.name()
        ));
    }
    let mut payload = Vec::with_capacity(entry.size() as usize);
    entry
        .read_to_end(&mut payload)
        .map_err(|error| format!("failed to extract executable: {error}"))?;
    if payload.len() < 2 || &payload[..2] != b"MZ" {
        return Err("payload is not a Windows executable".into());
    }
    Ok(payload)
}

#[cfg(target_os = "windows")]
fn stage_payload(target: &Path, payload: &[u8]) -> std::io::Result<PathBuf> {
    let directory = tempfile::Builder::new()
        .prefix("queryone-byok-portable-update-")
        .tempdir()?;
    let name = target
        .file_name()
        .ok_or_else(|| std::io::Error::other("application executable has no file name"))?;
    let path = directory.path().join(name);
    fs::write(&path, payload)?;
    let _ = directory.keep();
    Ok(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    fn update_zip(name: &str, payload: &[u8]) -> Vec<u8> {
        let mut bytes = Cursor::new(Vec::new());
        {
            let mut archive = zip::ZipWriter::new(&mut bytes);
            archive
                .start_file(name, zip::write::SimpleFileOptions::default())
                .unwrap();
            archive.write_all(payload).unwrap();
            archive.finish().unwrap();
        }
        bytes.into_inner()
    }

    #[test]
    fn extracts_the_single_expected_windows_executable() {
        let bytes = update_zip(WINDOWS_PAYLOAD_NAME, b"MZpayload");
        assert_eq!(extract_windows_payload(&bytes).unwrap(), b"MZpayload");
    }

    #[test]
    fn rejects_unexpected_or_non_executable_payloads() {
        let wrong_name = update_zip("other.exe", b"MZpayload");
        assert!(extract_windows_payload(&wrong_name).is_err());
        let wrong_content = update_zip(WINDOWS_PAYLOAD_NAME, b"not an executable");
        assert!(extract_windows_payload(&wrong_content).is_err());
    }

    #[test]
    fn compares_semantic_versions_for_updates() {
        assert!(is_newer_version("1.1.8", "1.1.9"));
        assert!(is_newer_version("1.1.9", "1.1.10"));
        assert!(is_newer_version("1.2.0-beta.1", "1.2.0"));
        assert!(!is_newer_version("1.1.9", "1.1.9"));
        assert!(!is_newer_version("1.1.10", "1.1.9"));
        assert!(!is_newer_version("1.2.0", "1.2.0-beta.1"));
    }

    #[test]
    fn resolves_update_metadata_without_requiring_windows_payload_for_notification() {
        let manifest: PortableManifest = serde_json::from_str(
            r#"{
                "version": "v1.1.18",
                "notes": "Fix hidden models and WorkBuddy",
                "platforms": {}
            }"#,
        )
        .unwrap();
        let resolved = resolve_manifest_update("1.1.17", manifest).expect("newer update");
        assert_eq!(resolved.version, "1.1.18");
        assert_eq!(
            resolved.release_url,
            "https://github.com/komeadanagito/queryone-byok/releases/tag/v1.1.18"
        );
        assert_eq!(
            resolved.notes.as_deref(),
            Some("Fix hidden models and WorkBuddy")
        );
        assert_eq!(resolved.windows_url, None);

        let same_manifest: PortableManifest =
            serde_json::from_str(r#"{"version":"1.1.18","platforms":{}}"#).unwrap();
        assert!(resolve_manifest_update("1.1.18", same_manifest).is_none());
    }

    #[test]
    fn resolves_macos_dmg_url_and_app_bundle_path() {
        let key = macos_platform_key();
        let raw = format!(
            r#"{{
                "version": "1.1.20",
                "platforms": {{
                    "{key}": {{
                        "url": "https://github.com/komeadanagito/queryone-byok/releases/download/v1.1.20/QueryOne-Byok_1.1.20_aarch64.dmg"
                    }}
                }}
            }}"#
        );
        let manifest: PortableManifest = serde_json::from_str(&raw).unwrap();
        let resolved = resolve_manifest_update("1.1.19", manifest).expect("newer update");
        assert!(resolved.macos_url.as_deref().unwrap().ends_with(".dmg"));

        assert_eq!(
            macos_app_bundle_from_exe(Path::new(
                "/Applications/QueryOne-Byok.app/Contents/MacOS/queryone-byok-desktop"
            )),
            Some(PathBuf::from("/Applications/QueryOne-Byok.app"))
        );
        assert_eq!(
            macos_app_bundle_from_exe(Path::new("/usr/local/bin/queryone-byok-desktop")),
            None
        );
    }

    fn test_http_client() -> reqwest::Client {
        reqwest::Client::builder()
            .no_proxy()
            .build()
            .expect("test HTTP client")
    }

    async fn spawn_mock_server(router: axum::Router) -> (String, tokio::task::JoinHandle<()>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind local mock server");
        let addr = listener.local_addr().expect("mock server local addr");
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, router).await;
        });
        (format!("http://{addr}"), handle)
    }

    #[tokio::test]
    async fn one_click_survives_a_temporary_manifest_outage() {
        use axum::{http::StatusCode, routing::get, Router};
        let first = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let router = Router::new().route(
            "/",
            get(move || {
                let busy = first.swap(false, std::sync::atomic::Ordering::SeqCst);
                async move {
                    if busy {
                        (StatusCode::BAD_GATEWAY, "")
                    } else {
                        (StatusCode::OK, r#"{"version":"1.0.3"}"#)
                    }
                }
            }),
        );
        let (url, task) = spawn_mock_server(router).await;
        assert_eq!(
            fetch_manifest(&test_http_client(), &url)
                .await
                .unwrap()
                .version,
            "1.0.3"
        );
        task.abort();
    }

    #[tokio::test]
    async fn one_install_resumes_a_partial_archive_after_a_temporary_server_failure() {
        use axum::{
            http::{HeaderMap, StatusCode},
            routing::get,
            Router,
        };
        use std::sync::atomic::{AtomicUsize, Ordering};
        let calls = std::sync::Arc::new(AtomicUsize::new(0));
        let count = calls.clone();
        let router = Router::new().route(
            "/file",
            get(move |headers: HeaderMap| {
                let n = count.fetch_add(1, Ordering::SeqCst);
                async move {
                    assert_eq!(headers["range"], "bytes=3-");
                    if n == 0 {
                        (StatusCode::SERVICE_UNAVAILABLE, [("retry-after", "0")], "")
                    } else {
                        (
                            StatusCode::PARTIAL_CONTENT,
                            [("content-range", "bytes 3-5/6")],
                            "def",
                        )
                    }
                }
            }),
        );
        let (base, task) = spawn_mock_server(router).await;
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("file");
        tokio::fs::write(part_path(&file), b"abc").await.unwrap();
        download_to_file_resumable(&test_http_client(), &format!("{base}/file"), &file)
            .await
            .unwrap();
        assert_eq!(tokio::fs::read(&file).await.unwrap(), b"abcdef");
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        task.abort();
    }

    #[tokio::test]
    async fn fresh_download_writes_complete_payload_and_removes_part_file() {
        use axum::{http::HeaderMap, routing::get, Router};
        use std::sync::{Arc, Mutex};

        let payload = b"fresh-update-installer-payload-0123456789".to_vec();
        let seen_ranges: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));

        let handler_payload = payload.clone();
        let handler_ranges = seen_ranges.clone();
        let router = Router::new().route(
            "/installer.dmg",
            get(move |headers: HeaderMap| {
                let payload = handler_payload.clone();
                let ranges = handler_ranges.clone();
                async move {
                    let range = headers
                        .get(axum::http::header::RANGE)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_owned);
                    ranges.lock().unwrap().push(range);
                    (axum::http::StatusCode::OK, payload)
                }
            }),
        );

        let (base_url, server) = spawn_mock_server(router).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("QueryOne-Byok_1.2.0.dmg");

        download_to_file_resumable(
            &test_http_client(),
            &format!("{base_url}/installer.dmg"),
            &dest,
        )
        .await
        .expect("fresh 200 download should succeed");

        assert_eq!(std::fs::read(&dest).unwrap(), payload);
        assert!(!part_path(&dest).exists());
        assert_eq!(*seen_ranges.lock().unwrap(), vec![None]);
        server.abort();
    }

    #[tokio::test]
    async fn resumes_existing_partial_download_with_http_range_206() {
        use axum::{
            http::{header, HeaderMap, StatusCode},
            routing::get,
            Router,
        };
        use std::sync::{Arc, Mutex};

        let payload = b"0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ".to_vec();
        let split_at = 14usize;
        let seen_ranges: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));

        let handler_payload = payload.clone();
        let handler_ranges = seen_ranges.clone();
        let router = Router::new().route(
            "/installer.dmg",
            get(move |headers: HeaderMap| {
                let payload = handler_payload.clone();
                let ranges = handler_ranges.clone();
                async move {
                    let range = headers
                        .get(header::RANGE)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_owned);
                    ranges.lock().unwrap().push(range.clone());
                    let expected = format!("bytes={split_at}-");
                    assert_eq!(range.as_deref(), Some(expected.as_str()));

                    let suffix = payload[split_at..].to_vec();
                    let content_range =
                        format!("bytes {split_at}-{}/{}", payload.len() - 1, payload.len());
                    (
                        StatusCode::PARTIAL_CONTENT,
                        [(header::CONTENT_RANGE, content_range)],
                        suffix,
                    )
                }
            }),
        );

        let (base_url, server) = spawn_mock_server(router).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("QueryOne-Byok_1.2.0_aarch64.dmg");
        let part = part_path(&dest);
        assert_eq!(
            part.file_name().and_then(|name| name.to_str()),
            Some("QueryOne-Byok_1.2.0_aarch64.dmg.part")
        );
        std::fs::write(&part, &payload[..split_at]).unwrap();

        download_to_file_resumable(
            &test_http_client(),
            &format!("{base_url}/installer.dmg"),
            &dest,
        )
        .await
        .expect("resumed 206 download should succeed");

        assert_eq!(std::fs::read(&dest).unwrap(), payload);
        assert!(!part.exists());
        assert_eq!(
            *seen_ranges.lock().unwrap(),
            vec![Some(format!("bytes={split_at}-"))]
        );
        server.abort();
    }

    #[tokio::test]
    async fn truncates_partial_file_when_server_ignores_range_and_returns_200() {
        use axum::{
            http::{header, HeaderMap, StatusCode},
            routing::get,
            Router,
        };
        use std::sync::{Arc, Mutex};

        let payload = b"complete-fresh-body-from-server".to_vec();
        let seen_ranges: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));

        let handler_payload = payload.clone();
        let handler_ranges = seen_ranges.clone();
        let router = Router::new().route(
            "/installer.zip",
            get(move |headers: HeaderMap| {
                let payload = handler_payload.clone();
                let ranges = handler_ranges.clone();
                async move {
                    let range = headers
                        .get(header::RANGE)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_owned);
                    ranges.lock().unwrap().push(range);
                    (StatusCode::OK, payload)
                }
            }),
        );

        let (base_url, server) = spawn_mock_server(router).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("QueryOne-Byok_1.2.0.zip");
        let part = part_path(&dest);
        std::fs::write(&part, b"stale-prefix").unwrap();

        download_to_file_resumable(
            &test_http_client(),
            &format!("{base_url}/installer.zip"),
            &dest,
        )
        .await
        .expect("200 fallback should truncate stale part and succeed");

        assert_eq!(std::fs::read(&dest).unwrap(), payload);
        assert!(!part.exists());
        assert_eq!(
            *seen_ranges.lock().unwrap(),
            vec![Some("bytes=12-".to_string())]
        );
        server.abort();
    }

    #[tokio::test]
    async fn recovers_from_416_by_discarding_corrupt_part_and_retrying_full_download_once() {
        use axum::{
            http::{header, HeaderMap, StatusCode},
            response::IntoResponse,
            routing::get,
            Router,
        };
        use std::sync::{Arc, Mutex};

        let payload = b"valid-installer-payload".to_vec();
        let seen_ranges: Arc<Mutex<Vec<Option<String>>>> = Arc::new(Mutex::new(Vec::new()));

        let handler_payload = payload.clone();
        let handler_ranges = seen_ranges.clone();
        let router = Router::new().route(
            "/installer.dmg",
            get(move |headers: HeaderMap| {
                let payload = handler_payload.clone();
                let ranges = handler_ranges.clone();
                async move {
                    let range = headers
                        .get(header::RANGE)
                        .and_then(|value| value.to_str().ok())
                        .map(str::to_owned);
                    ranges.lock().unwrap().push(range.clone());
                    if range.is_some() {
                        (
                            StatusCode::RANGE_NOT_SATISFIABLE,
                            [(header::CONTENT_RANGE, format!("bytes */{}", payload.len()))],
                            Vec::new(),
                        )
                            .into_response()
                    } else {
                        (StatusCode::OK, payload).into_response()
                    }
                }
            }),
        );

        let (base_url, server) = spawn_mock_server(router).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("QueryOne-Byok_1.2.0.dmg");
        let part = part_path(&dest);
        let corrupt = vec![b'X'; payload.len() + 32];
        std::fs::write(&part, &corrupt).unwrap();

        download_to_file_resumable(
            &test_http_client(),
            &format!("{base_url}/installer.dmg"),
            &dest,
        )
        .await
        .expect("416 should discard corrupt part and succeed on full retry");

        assert_eq!(std::fs::read(&dest).unwrap(), payload);
        assert!(!part.exists());
        assert_eq!(
            *seen_ranges.lock().unwrap(),
            vec![Some(format!("bytes={}-", corrupt.len())), None]
        );
        server.abort();
    }

    #[tokio::test]
    async fn stops_after_one_416_retry_and_preserves_part_on_server_error() {
        use axum::{http::StatusCode, routing::get, Router};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };

        let attempts_416 = Arc::new(AtomicUsize::new(0));
        let counter = attempts_416.clone();
        let router = Router::new()
            .route(
                "/always-416",
                get(move || {
                    let counter = counter.clone();
                    async move {
                        counter.fetch_add(1, Ordering::SeqCst);
                        StatusCode::RANGE_NOT_SATISFIABLE
                    }
                }),
            )
            .route(
                "/server-error",
                get(|| async { StatusCode::SERVICE_UNAVAILABLE }),
            );

        let (base_url, server) = spawn_mock_server(router).await;
        let dir = tempfile::tempdir().unwrap();

        let dest_416 = dir.path().join("always-416.dmg");
        std::fs::write(part_path(&dest_416), b"stale-bytes").unwrap();
        let err = download_to_file_resumable(
            &test_http_client(),
            &format!("{base_url}/always-416"),
            &dest_416,
        )
        .await
        .expect_err("repeated 416 must fail after a single retry");
        assert!(err.contains("416"), "error should mention 416: {err}");
        assert_eq!(attempts_416.load(Ordering::SeqCst), 2);
        assert!(!dest_416.exists());

        let dest_503 = dir.path().join("server-error.dmg");
        let part_503 = part_path(&dest_503);
        std::fs::write(&part_503, b"keep-my-progress").unwrap();
        assert!(download_to_file_resumable(
            &test_http_client(),
            &format!("{base_url}/server-error"),
            &dest_503,
        )
        .await
        .is_err());
        assert_eq!(std::fs::read(&part_503).unwrap(), b"keep-my-progress");
        assert!(!dest_503.exists());
        server.abort();
    }

    #[tokio::test]
    async fn rejects_mismatched_content_range_on_206_without_corrupting_part() {
        use axum::{
            http::{header, StatusCode},
            routing::get,
            Router,
        };

        let router = Router::new().route(
            "/bad-range",
            get(|| async {
                (
                    StatusCode::PARTIAL_CONTENT,
                    [(header::CONTENT_RANGE, "bytes 0-9/20")],
                    b"0123456789".to_vec(),
                )
            }),
        );

        let (base_url, server) = spawn_mock_server(router).await;
        let dir = tempfile::tempdir().unwrap();
        let dest = dir.path().join("bad-range.dmg");
        let part = part_path(&dest);
        std::fs::write(&part, b"12345").unwrap();

        let err = download_to_file_resumable(
            &test_http_client(),
            &format!("{base_url}/bad-range"),
            &dest,
        )
        .await
        .expect_err("mismatched Content-Range start must fail");
        assert!(
            err.contains("Content-Range start 0 does not match requested offset 5"),
            "unexpected error: {err}"
        );
        assert_eq!(std::fs::read(&part).unwrap(), b"12345");
        assert!(!dest.exists());
        server.abort();
    }
}
