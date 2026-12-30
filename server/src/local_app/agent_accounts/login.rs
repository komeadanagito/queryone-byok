//! Runs official browser sign-ins without opening a terminal or exposing CLI output.
use super::{native::Snapshot, storage, Accounts, Action, Failure, Result, Summary, Tool};
use crate::local_app::cli_tools::{build_hidden_command, resolve_executable};
use process_wrap::tokio::*;
use std::{path::Path, time::Duration};
use tokio::{
    io::{AsyncRead, AsyncReadExt},
    sync::mpsc,
};

impl Tool {
    fn login(self) -> (&'static str, &'static [&'static str]) {
        match self {
            Self::Codex => ("codex", &["login"]),
            Self::ClaudeCode => ("claude", &["auth", "login"]),
            Self::Opencode => ("opencode", &["console", "login"]),
            Self::Grok => ("grok", &["login", "--oauth"]),
        }
    }
}

impl Accounts {
    pub(crate) async fn login(&self, links: mpsc::Sender<String>) -> Result<Vec<Summary>> {
        let binary = resolve_executable(self.tool.login().0).ok_or(Failure::NotInstalled)?;
        self.login_with(&binary, links).await
    }

    pub(super) async fn login_with(
        &self,
        executable: &Path,
        links: mpsc::Sender<String>,
    ) -> Result<Vec<Summary>> {
        let _guard = storage::lock(&self.vault.with_extension("login.lock"))?;
        let before = self
            .run(Action::List)
            .await?
            .into_iter()
            .filter(|r| r.active)
            .map(|r| r.id)
            .collect();
        let parent = self.vault.parent().ok_or(Failure::Storage)?;
        let temp = tempfile::Builder::new()
            .prefix("sign-in-")
            .tempdir_in(parent)?;
        let home = temp.path();
        let mut stage = Accounts::in_home(self.tool, home, parent);
        let dir = stage.live.parent().ok_or(Failure::Storage)?;
        storage::private_dir(dir)?;
        let mut cmd = build_hidden_command(executable, self.tool.login().1);
        // Windows keeps a process's working directory open during termination.
        // Use the private parent so cancellation can remove the staged profile.
        cmd.current_dir(parent)
            .env("NO_COLOR", "1")
            .env("COLUMNS", "8192");
        // The regular CLI's tokens and custom endpoints must not satisfy the
        // fresh sign-in, or be replaced before the exit status has been checked.
        for key in [
            "OPENAI_API_KEY",
            "CODEX_API_KEY",
            "CODEX_ACCESS_TOKEN",
            "ANTHROPIC_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "ANTHROPIC_BASE_URL",
            "CLAUDE_CODE_OAUTH_TOKEN",
            "OPENCODE_AUTH_CONTENT",
            "OPENCODE_CONFIG",
            "OPENCODE_CONFIG_CONTENT",
            "OPENCODE_CONFIG_DIR",
            "XAI_API_KEY",
            "GROK_API_KEY",
        ] {
            cmd.env_remove(key);
        }
        match self.tool {
            Tool::Codex => {
                std::fs::write(
                    dir.join("config.toml"),
                    b"cli_auth_credentials_store = \"file\"\n",
                )?;
                cmd.env("CODEX_HOME", dir);
            }
            Tool::ClaudeCode => {
                cmd.env("CLAUDE_CONFIG_DIR", dir);
                stage.profile = Some(dir.join(".claude.json"));
            }
            Tool::Opencode => {
                // Console owns its tokens and commits them after browser approval.
                // Keep its live data directory, isolating project and plugin settings.
                let data = self
                    .live
                    .parent()
                    .and_then(Path::parent)
                    .ok_or(Failure::Storage)?;
                cmd.env("OPENCODE_DISABLE_AUTOUPDATE", "1")
                    .env("XDG_DATA_HOME", data)
                    .env("XDG_CONFIG_HOME", home.join(".config"))
                    .env("XDG_STATE_HOME", home.join(".local/state"))
                    .env("XDG_CACHE_HOME", home.join(".cache"));
                let previous = self.console_account().await?;
                if let Some(current) = &previous {
                    self.run(Action::Save {
                        id: current.id.clone(),
                    })
                    .await?;
                }
                tokio::time::timeout(
                    Duration::from_secs(600),
                    wait_for_login(self.tool, cmd, links),
                )
                .await
                .map_err(|_| Failure::LoginTimeout)??;
                let current = self.console_account().await?.ok_or(Failure::LoginFailed)?;
                // The CLI also exits successfully when its device code is rejected.
                if previous.is_some_and(|e| e.data == current.data) {
                    return Err(Failure::LoginFailed);
                }
                return self.run(Action::Save { id: current.id }).await;
            }
            Tool::Grok => {
                cmd.env("GROK_HOME", dir).env("GROK_AUTH_PATH", &stage.live);
            }
        }

        tokio::time::timeout(SIGN_IN_TIMEOUT, wait_for_login(self.tool, cmd, links))
            .await
            .map_err(|_| Failure::LoginTimeout)??;
        let mut entries = Snapshot::read(&stage)?.entries(self.tool)?;
        if entries.len() != 1 {
            return Err(Failure::LoginFailed);
        }
        self.commit(Action::Login {}, Some((before, entries.remove(0))))
            .await
    }
}

const SIGN_IN_TIMEOUT: Duration = Duration::from_secs(300);

// CLI output can contain callback URLs, arbitrary configuration text and secrets.
// Only forward an authorization request from the selected tool's own login flow.
pub(super) fn authorization_url(tool: Tool, line: &str) -> Option<String> {
    let offset = line.find("https://")?;
    let candidate = line[offset..]
        .split(|c: char| c.is_whitespace() || c.is_control())
        .next()?;
    if candidate.len() > 8192 {
        return None;
    }
    let url = url::Url::parse(candidate).ok()?;
    if url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return None;
    }
    match (tool, url.host_str()?, url.path()) {
        (Tool::Opencode, "opencode.ai", "/console/device") => {
            let mut code = false;
            let mut client = false;
            for (key, value) in url.query_pairs() {
                match key.as_ref() {
                    "client_id" if !client && value == "opencode-cli" => client = true,
                    "user_code"
                        if !code
                            && value.len() == 9
                            && value.bytes().enumerate().all(|(i, c)| {
                                if i == 4 {
                                    c == b'-'
                                } else {
                                    c.is_ascii_alphanumeric()
                                }
                            }) =>
                    {
                        code = true
                    }
                    _ => return None,
                }
            }
            return (code && client).then(|| url.to_string());
        }
        (Tool::Codex, "auth.openai.com", "/oauth/authorize")
        | (
            Tool::ClaudeCode,
            "claude.ai" | "platform.claude.com" | "console.anthropic.com",
            "/oauth/authorize",
        )
        | (Tool::Grok, "auth.x.ai", "/oauth2/authorize") => {}
        _ => return None,
    }
    let mut client = false;
    let mut state = false;
    for (key, value) in url.query_pairs() {
        match key.to_ascii_lowercase().as_str() {
            "client_id" => client = !value.is_empty(),
            "state" => state = !value.is_empty(),
            "code" if tool == Tool::ClaudeCode && value == "true" => {}
            "token" | "code" | "access_token" | "refresh_token" | "id_token" | "client_secret"
            | "code_verifier" => return None,
            _ => {}
        }
    }
    (client && state).then(|| url.to_string())
}

async fn drain_prompts(
    tool: Tool,
    mut stream: impl AsyncRead + Unpin,
    links: &mpsc::Sender<String>,
) {
    let mut chunk = [0u8; 4096];
    let mut line = Vec::new();
    // A noisy CLI must never block on a full pipe or grow memory without bound.
    let mut found = false;
    while let Ok(n) = stream.read(&mut chunk).await {
        if n == 0 {
            break;
        }
        if found {
            continue;
        }
        for &byte in &chunk[..n] {
            if matches!(byte, b'\r' | b'\n') {
                if let Some(link) = authorization_url(tool, &String::from_utf8_lossy(&line)) {
                    let _ = links.try_send(link);
                    found = true;
                    break;
                }
                line.clear();
            } else if line.len() < 16384 {
                line.push(byte);
            }
        }
    }
}

async fn wait_for_login(
    tool: Tool,
    cmd: tokio::process::Command,
    links: mpsc::Sender<String>,
) -> Result<()> {
    // Windows npm shims spawn Node and sometimes a native CLI. Killing just the
    // shell would leave the callback port occupied when the user retries.
    let mut wrapped = CommandWrap::from(cmd);
    #[cfg(windows)]
    wrapped.wrap(CreationFlags(0x0800_0000)).wrap(JobObject);
    #[cfg(unix)]
    wrapped.wrap(ProcessGroup::leader());
    let mut child = wrapped
        .wrap(KillOnDrop)
        .spawn()
        .map_err(|_| Failure::LoginFailed)?;
    let out = child.stdout().take().ok_or(Failure::LoginFailed)?;
    let err = child.stderr().take().ok_or(Failure::LoginFailed)?;
    let (status, _, _) = tokio::join!(
        child.wait(),
        drain_prompts(tool, out, &links),
        drain_prompts(tool, err, &links)
    );
    if !status.is_ok_and(|s| s.success()) {
        return Err(Failure::LoginFailed);
    }
    Ok(())
}
