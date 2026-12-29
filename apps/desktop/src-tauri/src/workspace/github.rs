//! Runs the desktop-only GitHub CLI browser sign-in while the IDE waits for authorization.
use std::{process::Stdio, sync::Mutex, time::Duration};
use tauri::ipc::JavaScriptChannelId;
use tokio::{
    io::{AsyncBufRead, AsyncBufReadExt, AsyncReadExt, BufReader, Lines},
    process::Command,
    time::timeout,
};
use tokio_util::sync::CancellationToken;

#[derive(serde::Deserialize)]
#[serde(tag = "action", rename_all = "lowercase")]
pub enum Action {
    Start { output: JavaScriptChannelId },
    Cancel,
}

#[derive(Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    MissingCli,
    InvalidChallenge,
    Timeout,
    Failed,
}

#[derive(Default)]
pub struct Login(Mutex<Option<(String, CancellationToken)>>);

impl Login {
    fn start(&self, id: &str) -> Result<CancellationToken, Failure> {
        let mut current = self.0.lock().map_err(|_| Failure::Failed)?;
        if current.is_some() {
            return Err(Failure::Failed);
        }
        let token = CancellationToken::new();
        *current = Some((id.to_owned(), token.clone()));
        Ok(token)
    }

    fn cancel(&self, id: &str) {
        if let Ok(mut current) = self.0.lock() {
            if let Some((_, token)) = current.take_if(|(owner, _)| owner == id) {
                token.cancel();
            }
        }
    }
}

// gh prints the code last or in parentheses depending on its clipboard setting.
fn verification_code(line: &str) -> Option<&str> {
    let notice = line.trim().strip_prefix("! ")?;
    let code = match notice.split_once('(') {
        Some((_, rest)) => rest.split_once(')')?.0,
        None => notice.split_ascii_whitespace().next_back()?,
    };
    (code.len() == 9
        && code.bytes().enumerate().all(|(i, c)| {
            if i == 4 {
                c == b'-'
            } else {
                c.is_ascii_uppercase() || c.is_ascii_digit()
            }
        }))
    .then_some(code)
}

// Only a GitHub device prompt may publish a short code, never raw CLI output.
async fn read_challenge(lines: &mut Lines<impl AsyncBufRead + Unpin>) -> Result<String, Failure> {
    let mut code = None;
    while let Some(line) = lines.next_line().await.map_err(|_| Failure::Failed)? {
        if line
            .split_ascii_whitespace()
            .any(|word| word == "https://github.com/login/device")
        {
            return code.ok_or(Failure::InvalidChallenge);
        }
        if let Some(value) = verification_code(&line) {
            code = Some(value.to_owned());
        }
    }
    Err(Failure::Failed)
}

async fn authorize(
    mut command: Command,
    show: impl FnOnce(String) -> Result<(), Failure>,
) -> Result<(), Failure> {
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let mut child = command
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(|error| match error.kind() {
            std::io::ErrorKind::NotFound => Failure::MissingCli,
            _ => Failure::Failed,
        })?;
    let stderr = child.stderr.take().ok_or(Failure::Failed)?;
    let mut lines = BufReader::new(stderr.take(65536)).lines();
    let code = timeout(Duration::from_secs(30), read_challenge(&mut lines))
        .await
        .map_err(|_| Failure::Timeout)??;
    show(code)?;
    timeout(Duration::from_secs(900), async {
        while lines
            .next_line()
            .await
            .map_err(|_| Failure::Failed)?
            .is_some()
        {}
        match child.wait().await {
            Ok(status) if status.success() => Ok(()),
            _ => Err(Failure::Failed),
        }
    })
    .await
    .map_err(|_| Failure::Timeout)?
}

fn login_command() -> Command {
    let mut command = Command::new("gh");
    // The desktop owns the clipboard so it can report failures and respect cancellation.
    command
        .args([
            "auth",
            "login",
            "--hostname",
            "github.com",
            "--web",
            "--clipboard=false",
            "--skip-ssh-key",
        ])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .env("NO_COLOR", "1")
        .env_remove("CLICOLOR_FORCE")
        .env_remove("GH_DEBUG");
    command
}

#[tauri::command]
pub async fn workspace_github_login(
    state: tauri::State<'_, Login>,
    webview: tauri::Webview,
    id: String,
    request: Action,
) -> Result<(), Failure> {
    let Action::Start { output } = request else {
        state.cancel(&id);
        return Ok(());
    };
    let channel = output.channel_on::<_, String>(webview);
    let token = state.start(&id)?;
    let result = token
        .run_until_cancelled(authorize(login_command(), |code| {
            channel.send(code).map_err(|_| Failure::Failed)
        }))
        .await;
    state.cancel(&id);
    result.unwrap_or(Err(Failure::Failed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_automatically_copied_github_code_still_opens_the_browser() {
        assert_eq!(
            verification_code("! One-time code (DEMO-1234) copied to clipboard\r\n"),
            Some("DEMO-1234")
        );
        assert_eq!(
            verification_code("! 请复制一次性验证码 DEMO-5678"),
            Some("DEMO-5678")
        );
    }

    #[test]
    fn only_the_short_verification_code_can_reach_the_ide() {
        assert_eq!(
            verification_code("! First copy your one-time code: ABCD-1234\r\n"),
            Some("ABCD-1234")
        );
        for text in [
            "Open this URL to continue in your web browser: https://github.com/login/device",
            "unknown output: ABCD-1234",
            "! First copy your one-time code: ABCD-1234 extra",
            "! First copy your one-time code: ABCD-12345678",
            "! First copy your one-time code: ghp_12345678",
            "! First copy your one-time code: 123456789",
            "! First copy your one-time code: abcd-1234",
            "! One-time code (ABCD-1234-extra) copied to clipboard",
            "! One-time code (ABCD-1234 copied to clipboard",
            "! One-time code (ghp_12345678) copied to clipboard",
        ] {
            assert_eq!(verification_code(text), None);
        }
    }

    #[test]
    fn cancellation_and_late_completion_cannot_interrupt_a_new_sign_in() {
        let logins = Login::default();
        let first = logins.start("first").unwrap();
        assert!(logins.start("duplicate").is_err());
        logins.cancel("first");
        assert!(first.is_cancelled());
        let second = logins.start("second").unwrap();
        logins.cancel("first");
        assert!(!second.is_cancelled());
        logins.cancel("second");
        assert!(second.is_cancelled());
    }

    #[tokio::test]
    async fn a_device_page_without_a_valid_code_fails_while_the_cli_is_still_waiting() {
        use tokio::io::AsyncWriteExt;
        let (reader, mut writer) = tokio::io::duplex(512);
        writer.write_all(b"! Missing code\nOpen this URL to continue in your web browser: https://github.com/login/device\n").await.unwrap();
        let mut lines = BufReader::new(reader).lines();
        let result = timeout(Duration::from_secs(1), read_challenge(&mut lines)).await;
        assert_eq!(result.unwrap(), Err(Failure::InvalidChallenge));
    }

    #[tokio::test]
    async fn a_code_without_the_official_verification_page_is_not_displayed() {
        let reply = b"! One-time code (ABCD-1234) copied to clipboard\nOpen this URL: https://example.org/login/device\n";
        let mut lines = BufReader::new(&reply[..]).lines();
        assert!(read_challenge(&mut lines).await.is_err());
    }

    #[tokio::test]
    async fn the_browser_receives_one_code_and_only_a_successful_process_refreshes_the_list() {
        for (exit, success) in [(0, true), (1, false)] {
            #[cfg(windows)]
            let mut command = Command::new("cmd.exe");
            #[cfg(windows)]
            command.args(["/D", "/V:OFF", "/C", &format!("echo ! One-time code (DEMO-1234) copied to clipboard 1>&2 & echo Open this URL to continue in your web browser: https://github.com/login/device 1>&2 & exit /B {exit}")]);
            #[cfg(not(windows))]
            let mut command = Command::new("sh");
            #[cfg(not(windows))]
            command.args(["-c", &format!("echo '! One-time code (DEMO-1234) copied to clipboard' >&2; echo 'Open this URL to continue in your web browser: https://github.com/login/device' >&2; exit {exit}")]);
            let mut received = Vec::new();
            let result = authorize(command, |code| {
                received.push(code);
                Ok(())
            })
            .await;
            assert_eq!(received, ["DEMO-1234"]);
            assert_eq!(result.is_ok(), success);
        }
    }

    #[tokio::test]
    async fn a_missing_github_cli_does_not_ask_the_user_for_a_code() {
        let result = authorize(Command::new("absent-queryone-gh-test"), |_| {
            panic!("unexpected code")
        })
        .await;
        assert_eq!(result, Err(Failure::MissingCli));
    }

    #[tokio::test]
    #[ignore = "requires the installed GitHub CLI and requests a real code from github.com"]
    async fn installed_cli_reaches_the_device_prompt_without_a_terminal() {
        let config = tempfile::tempdir().unwrap();
        let mut command = login_command();
        command
            .env("GH_CONFIG_DIR", config.path())
            .env("GH_BROWSER", "queryone-test-no-browser")
            .env_remove("GH_TOKEN")
            .env_remove("GITHUB_TOKEN");
        let mut delivered = false;
        let result = authorize(command, |_| {
            // End the child before authorization. No code is logged, copied or opened.
            delivered = true;
            Err(Failure::Failed)
        })
        .await;
        assert!(delivered, "GitHub device prompt not received: {result:?}");
    }
}
