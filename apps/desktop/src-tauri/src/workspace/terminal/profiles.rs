//! Enumerates installed project shells and builds commands only for the supported profiles.
use portable_pty::CommandBuilder;
use std::path::Path;

#[derive(Debug, serde::Deserialize, serde::Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Profile {
    #[cfg(windows)]
    Powershell,
    #[cfg(windows)]
    Cmd,
    #[cfg(windows)]
    Wsl { name: String },
    #[cfg(not(windows))]
    Login { name: String },
}

#[cfg(not(windows))]
pub async fn available() -> Vec<Profile> {
    let shell = CommandBuilder::new_default_prog().get_shell();
    let name = Path::new(&shell)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    vec![Profile::Login { name }]
}

#[cfg(windows)]
fn system_executable(path: &str) -> std::path::PathBuf {
    let root = std::env::var_os("SystemRoot").unwrap_or_else(|| "C:\\Windows".into());
    Path::new(&root).join("System32").join(path)
}

#[cfg(windows)]
pub(super) fn distributions(bytes: &[u8]) -> Vec<String> {
    // Most WSL builds write UTF-16LE even when their output is redirected to a pipe.
    let text = if bytes.starts_with(&[0xff, 0xfe]) || bytes.contains(&0) {
        let words: Vec<_> = bytes
            .chunks_exact(2)
            .map(|pair| u16::from_le_bytes([pair[0], pair[1]]))
            .collect();
        String::from_utf16_lossy(&words)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    };
    text.trim_start_matches('\u{feff}')
        .lines()
        .map(str::trim)
        .filter(|name| valid_distribution(name))
        .map(str::to_owned)
        .collect()
}

#[cfg(windows)]
fn valid_distribution(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('-')
        && !name.chars().any(char::is_control)
        && !matches!(name, "docker-desktop" | "docker-desktop-data")
}

#[cfg(windows)]
pub async fn available() -> Vec<Profile> {
    use std::{process::Stdio, time::Duration};
    let mut profiles = vec![Profile::Powershell, Profile::Cmd];
    let mut wsl = tokio::process::Command::new(system_executable("wsl.exe"));
    wsl.args(["--list", "--quiet"])
        .stdin(Stdio::null())
        .creation_flags(0x0800_0000)
        .kill_on_drop(true);
    if let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(2), wsl.output()).await {
        if out.status.success() {
            profiles.extend(
                distributions(&out.stdout)
                    .into_iter()
                    .map(|name| Profile::Wsl { name }),
            );
        }
    }
    profiles
}

impl Profile {
    pub(super) fn command(&self, path: &Path) -> Result<CommandBuilder, String> {
        let mut command = match self {
            #[cfg(not(windows))]
            Self::Login { .. } => CommandBuilder::new_default_prog(),
            #[cfg(windows)]
            Self::Powershell => {
                CommandBuilder::new(system_executable(r"WindowsPowerShell\v1.0\powershell.exe"))
            }
            #[cfg(windows)]
            Self::Cmd => CommandBuilder::new(system_executable("cmd.exe")),
            #[cfg(windows)]
            Self::Wsl { name } => {
                if !valid_distribution(name) {
                    return Err("WSL requires a valid distribution name".into());
                }
                let mut wsl = CommandBuilder::new(system_executable("wsl.exe"));
                wsl.args(["--distribution", name, "--cd"]);
                wsl.arg(path);
                wsl
            }
        };
        command.cwd(path);
        Ok(command)
    }
}
