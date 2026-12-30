//! Resolves native CLI state and commits only the selected account's login.
use super::{format, storage, Accounts, Entry, Failure, Result, Tool};
use serde_json::{json, Value};
use std::{
    env, fs,
    path::{Path, PathBuf},
};

fn location(variable: &str) -> Option<PathBuf> {
    env::var_os(variable)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

impl Tool {
    pub(super) fn key(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude_code",
            Self::Codex => "codex",
            Self::Opencode => "opencode",
            Self::Grok => "grok",
        }
    }

    fn default_file(self, home: &Path) -> PathBuf {
        home.join(match self {
            Self::Codex => ".codex/auth.json",
            Self::ClaudeCode => ".claude/.credentials.json",
            Self::Opencode => ".local/share/opencode/auth.json",
            Self::Grok => ".grok/auth.json",
        })
    }

    pub(crate) fn file(self, home: &Path) -> PathBuf {
        let override_path = match self {
            Self::Codex => location("CODEX_HOME").map(|dir| dir.join("auth.json")),
            Self::ClaudeCode => {
                location("CLAUDE_CONFIG_DIR").map(|dir| dir.join(".credentials.json"))
            }
            Self::Opencode => location("XDG_DATA_HOME").map(|dir| dir.join("opencode/auth.json")),
            Self::Grok => location("GROK_AUTH_PATH")
                .or_else(|| location("GROK_HOME").map(|dir| dir.join("auth.json"))),
        };
        override_path.unwrap_or_else(|| self.default_file(home))
    }
}

impl Accounts {
    pub(crate) fn system(tool: Tool) -> Result<Self> {
        let home = dirs::home_dir().ok_or(Failure::Storage)?;
        let managed = crate::config::managed_data_dir().map_err(|_| Failure::Storage)?;
        let mut accounts = Self::in_home(tool, &home, &managed);
        accounts.live = tool.file(&home);
        if tool == Tool::ClaudeCode {
            let local = accounts.live.with_file_name(".claude.json");
            if local.exists() || location("CLAUDE_CONFIG_DIR").is_some() {
                accounts.profile = Some(local);
            }
        }
        Ok(accounts)
    }

    pub(super) fn in_home(tool: Tool, home: &Path, managed: &Path) -> Self {
        Self {
            tool,
            live: tool.default_file(home),
            profile: (tool == Tool::ClaudeCode).then(|| home.join(".claude.json")),
            vault: managed
                .join("agent-accounts")
                .join(tool.key())
                .with_extension("vault"),
        }
    }

    pub(super) fn check_store(&self) -> Result<()> {
        if self.tool == Tool::Codex {
            let config = self.live.with_file_name("config.toml");
            if let Some(bytes) = storage::read(&config)? {
                let table: toml::Table =
                    toml::from_slice(&bytes).map_err(|_| Failure::InvalidLive)?;
                if table
                    .get("cli_auth_credentials_store")
                    .is_some_and(|v| v.as_str() != Some("file"))
                {
                    return Err(Failure::UnsupportedStore);
                }
            }
        }
        Ok(())
    }

    // The marker contains only an opaque id. If a crash happened before the
    // credential rename, the previous profile is still correct.
    pub(super) fn recover_profile(&self, saved: &[Entry]) -> Result<()> {
        let Some(path) = &self.profile else {
            return Ok(());
        };
        let marker = self.vault.with_extension("pending");
        let Some(id) = storage::read(&marker)? else {
            return Ok(());
        };
        let live = Snapshot::read(self)?;
        if let Some(entry) = saved.iter().find(|row| row.id.as_bytes() == id) {
            // The previous profile still determines the local identity until this
            // write succeeds. Match the credential that actually reached disk.
            if live.auth["claudeAiOauth"] == entry.data {
                write_profile(path, entry.profile.as_ref())?;
            }
        }
        fs::remove_file(marker)?;
        Ok(())
    }
}

fn read_object(path: &Path) -> Result<Value> {
    match storage::read(path)? {
        Some(raw) => format::object(&raw).map_err(|_| Failure::InvalidLive),
        None => Ok(json!({})),
    }
}

fn write_profile(path: &Path, profile: Option<&Value>) -> Result<()> {
    let mut state = read_object(path)?;
    if state.get("oauthAccount") == profile {
        return Ok(());
    }
    if let Some(profile) = profile {
        state["oauthAccount"] = profile.clone();
    } else {
        state
            .as_object_mut()
            .ok_or(Failure::InvalidLive)?
            .remove("oauthAccount");
    }
    storage::replace(
        path,
        &serde_json::to_vec_pretty(&state).map_err(|_| Failure::Storage)?,
    )
}

pub(super) struct Snapshot {
    auth: Value,
    profile: Option<Value>,
}

impl Snapshot {
    pub fn read(accounts: &Accounts) -> Result<Self> {
        let auth = read_object(&accounts.live)?;
        let profile = if let Some(path) = &accounts.profile {
            read_object(path)?.get("oauthAccount").cloned()
        } else {
            None
        };
        Ok(Self { auth, profile })
    }

    pub fn entries(&self, tool: Tool) -> Result<Vec<Entry>> {
        format::entries(tool, &self.auth, self.profile.as_ref(), false)
            .map_err(|_| Failure::InvalidLive)
    }

    pub fn activate(mut self, accounts: &Accounts, entry: &Entry) -> Result<()> {
        if read_object(&accounts.live)? != self.auth {
            return Err(Failure::Conflict);
        }
        entry.apply(accounts.tool, &mut self.auth);
        let bytes = serde_json::to_vec_pretty(&self.auth).map_err(|_| Failure::Storage)?;
        let marker = accounts.vault.with_extension("pending");
        if accounts.profile.is_some() {
            storage::replace(&marker, entry.id.as_bytes())?;
        }
        storage::replace(&accounts.live, &bytes)?;
        if let Some(path) = &accounts.profile {
            write_profile(path, entry.profile.as_ref())?;
            fs::remove_file(marker)?;
        }
        Ok(())
    }
}
