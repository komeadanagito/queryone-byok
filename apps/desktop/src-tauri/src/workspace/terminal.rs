//! Owns the local desktop Agent terminal and its interactive project shell.
mod profiles;
use portable_pty::{native_pty_system, MasterPty, PtySize};
pub use profiles::Profile;
use std::{
    io::{Read, Write},
    path::Path,
    sync::Mutex,
};
use tauri::ipc::{JavaScriptChannelId, Response};

pub struct Shell {
    pub(super) input: Box<dyn Write + Send>,
    #[cfg(windows)]
    master: std::sync::Weak<Mutex<Box<dyn MasterPty + Send>>>,
    #[cfg(windows)]
    child: Box<dyn portable_pty::ChildKiller + Send + Sync>,
    #[cfg(not(windows))]
    master: Box<dyn MasterPty + Send>,
    #[cfg(not(windows))]
    child: Box<dyn portable_pty::Child + Send + Sync>,
}

fn size(cols: u16, rows: u16) -> PtySize {
    PtySize {
        cols: cols.max(2),
        rows: rows.max(1),
        ..Default::default()
    }
}

impl Shell {
    pub(super) fn start(
        path: &Path,
        cols: u16,
        rows: u16,
        profile: &Profile,
    ) -> Result<(Self, Box<dyn Read + Send>), String> {
        let pair = native_pty_system()
            .openpty(size(cols, rows))
            .map_err(|e| format!("Opening project PTY failed: {e}"))?;
        let mut command = profile.command(path)?;
        command.env("TERM", "xterm-256color");
        command.env("COLORTERM", "truecolor");
        let reader = pair
            .master
            .try_clone_reader()
            .map_err(|e| format!("Opening terminal output failed: {e}"))?;
        let input = pair
            .master
            .take_writer()
            .map_err(|e| format!("Opening terminal input failed: {e}"))?;
        let child = pair
            .slave
            .spawn_command(command)
            .map_err(|e| format!("Starting project shell failed: {e}"))?;
        #[cfg(windows)]
        let (master, child) = {
            // ConPTY keeps its output pipe open after the child exits. The waiter
            // must own the last strong handle so the reader sees EOF without a tab close.
            let owner = std::sync::Arc::new(Mutex::new(pair.master));
            let master = std::sync::Arc::downgrade(&owner);
            let killer = child.clone_killer();
            std::thread::spawn(move || {
                let mut child = child;
                let _ = child.wait();
                drop(owner);
            });
            (master, killer)
        };
        #[cfg(not(windows))]
        let master = pair.master;
        Ok((
            Self {
                master,
                input,
                child,
            },
            reader,
        ))
    }

    pub(super) fn resize(&self, cols: u16, rows: u16) -> Result<(), String> {
        #[cfg(windows)]
        let handle = self.master.upgrade().ok_or("Project shell closed")?;
        #[cfg(windows)]
        let master = handle
            .lock()
            .map_err(|_| "Project terminal state unavailable")?;
        #[cfg(not(windows))]
        let master = &self.master;
        master
            .resize(size(cols, rows))
            .map_err(|e| format!("Resizing project terminal failed: {e}"))
    }
}

impl Drop for Shell {
    fn drop(&mut self) {
        #[cfg(windows)]
        if self.master.strong_count() != 0 {
            let _ = self.child.kill();
        }
        #[cfg(not(windows))]
        if !matches!(self.child.try_wait(), Ok(Some(_))) {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Action {
    Profiles,
    Open {
        path: String,
        cols: u16,
        rows: u16,
        profile: Profile,
    },
    Input {
        data: String,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Close,
}

pub type Terminal = Mutex<std::collections::HashMap<String, Shell>>;

#[tauri::command]
pub async fn workspace_terminal(
    state: tauri::State<'_, Terminal>,
    id: String,
    request: Action,
    webview: tauri::Webview,
    output: Option<JavaScriptChannelId>,
) -> Result<Option<Vec<Profile>>, String> {
    let shells = || {
        state
            .lock()
            .map_err(|_| "Project terminal state unavailable")
    };
    match request {
        Action::Profiles => return Ok(Some(profiles::available().await)),
        Action::Open {
            path,
            cols,
            rows,
            profile,
        } => {
            let channel = output
                .ok_or("Missing terminal output channel")?
                .channel_on::<_, Response>(webview);
            let (shell, mut reader) = tauri::async_runtime::spawn_blocking(move || {
                Shell::start(super::directory(&path)?, cols, rows, &profile)
            })
            .await
            .map_err(|e| e.to_string())??;
            shells()?.insert(id, shell);
            std::thread::spawn(move || {
                let mut buffer = [0; 16384];
                while let Ok(count) = reader.read(&mut buffer) {
                    if count == 0
                        || channel
                            .send(Response::new(buffer[..count].to_vec()))
                            .is_err()
                    {
                        break;
                    }
                }
                let _ = channel.send(Response::new(Vec::<u8>::new()));
            });
        }
        Action::Input { data } => shells()?
            .get_mut(&id)
            .ok_or("Project shell closed")?
            .input
            .write_all(data.as_bytes())
            .map_err(|e| format!("Writing terminal input failed: {e}"))?,
        Action::Resize { cols, rows } => shells()?
            .get(&id)
            .ok_or("Project shell closed")?
            .resize(cols, rows)?,
        Action::Close => {
            let shell = shells()?.remove(&id);
            drop(shell);
        }
    }
    Ok(None)
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn the_windows_picker_lists_installed_distributions_without_docker_services() {
        let list = "\u{feff}Ubuntu\r\n\r\ndocker-desktop\r\nDebian\r\ndocker-desktop-data\r\n";
        let bytes: Vec<_> = list.encode_utf16().flat_map(u16::to_le_bytes).collect();
        assert_eq!(profiles::distributions(&bytes), ["Ubuntu", "Debian"]);
        assert_eq!(profiles::distributions(b"Ubuntu\r\n"), ["Ubuntu"]);
        assert!(profiles::distributions(b"").is_empty());
    }

    #[test]
    fn terminal_picker_cannot_launch_an_arbitrary_program_or_wsl_switch() {
        assert!(serde_json::from_str::<Profile>(r#"{"kind":"unknown"}"#).is_err());
        let shell = Profile::Wsl {
            name: "--help".into(),
        };
        assert!(shell.command(Path::new("C:/")).is_err());
    }

    #[test]
    fn a_wsl_profile_opens_the_selected_distribution_in_the_whole_project_path() {
        let shell = Profile::Wsl {
            name: "Ubuntu".into(),
        };
        let command = shell.command(Path::new(r"E:\project files\项目")).unwrap();
        let args = &command.get_argv()[1..];
        assert_eq!(
            args,
            ["--distribution", "Ubuntu", "--cd", r"E:\project files\项目"]
        );
    }

    #[test]
    fn powershell_and_command_prompt_start_in_the_project_and_accept_input() {
        for (profile, input) in [
            (Profile::Powershell, "Get-Content proof.txt\r"),
            (Profile::Cmd, "type proof.txt\r"),
        ] {
            let root = tempfile::tempdir().unwrap();
            std::fs::write(root.path().join("proof.txt"), "project_shell_ready").unwrap();
            let (mut shell, mut reader) = Shell::start(root.path(), 80, 24, &profile).unwrap();
            let (tx, rx) = mpsc::channel();
            std::thread::spawn(move || {
                let mut bytes = [0; 4096];
                while let Ok(n) = reader.read(&mut bytes) {
                    if n == 0 || tx.send(bytes[..n].to_vec()).is_err() {
                        break;
                    }
                }
            });
            shell.resize(91, 27).unwrap();
            let mut text = String::new();
            let mut sent = false;
            let deadline = std::time::Instant::now() + Duration::from_secs(15);
            while let Ok(chunk) =
                rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
            {
                text.push_str(&String::from_utf8_lossy(&chunk));
                // A real xterm replies to the initial cursor-position query before accepting input.
                if text.contains("\x1b[6n") {
                    shell.input.write_all(b"\x1b[1;1R").unwrap();
                    text = text.replace("\x1b[6n", "");
                }
                if !sent && text.contains('>') {
                    shell.input.write_all(input.as_bytes()).unwrap();
                    sent = true;
                }
                if text.contains("project_shell_ready") {
                    break;
                }
            }
            assert!(
                text.contains("project_shell_ready"),
                "{profile:?} did not read the project file (sent={sent}, bytes={})",
                text.len()
            );
            shell.input.write_all(b"exit\r").unwrap();
            let deadline = std::time::Instant::now() + Duration::from_secs(4);
            loop {
                match rx.recv_timeout(deadline.saturating_duration_since(std::time::Instant::now()))
                {
                    Ok(chunk) => {
                        text.push_str(&String::from_utf8_lossy(&chunk));
                        if text.contains("\x1b[6n") {
                            let _ = shell.input.write_all(b"\x1b[1;1R");
                            text = text.replace("\x1b[6n", "");
                        }
                    }
                    Err(mpsc::RecvTimeoutError::Disconnected) => break,
                    Err(mpsc::RecvTimeoutError::Timeout) => {
                        panic!("{profile:?} did not signal exit while the tab stayed open")
                    }
                }
            }
        }
    }
}
