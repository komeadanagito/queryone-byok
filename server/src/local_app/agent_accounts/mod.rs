//! Manages locally saved sign-ins separately from agent model and routing settings.
mod console;
mod format;
mod login;
mod native;
mod plan;
mod storage;
#[cfg(test)]
mod tests;

use format::Entry;
pub(crate) use format::Summary;
use native::Snapshot;
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Tool {
    Codex,
    ClaudeCode,
    Opencode,
    Grok,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Failure {
    InvalidFile,
    InvalidLive,
    InvalidName,
    UnsupportedStore,
    Storage,
    Vault,
    Busy,
    Conflict,
    Missing,
    NotInstalled,
    LoginFailed,
    LoginTimeout,
}

impl From<std::io::Error> for Failure {
    fn from(_: std::io::Error) -> Self {
        Self::Storage
    }
}

type Result<T> = std::result::Result<T, Failure>;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "snake_case", deny_unknown_fields)]
pub(crate) enum Action {
    List,
    Login {},
    Connect { provider: String, key: String },
    Save { id: String },
    Import { json: String },
    Switch { id: String },
    Rename { id: String, name: String },
    Remove { id: String },
}

pub(crate) struct Accounts {
    tool: Tool,
    live: PathBuf,
    vault: PathBuf,
    profile: Option<PathBuf>,
}

fn upsert(saved: &mut Vec<Entry>, mut entry: Entry) {
    if let Some(previous) = saved.iter_mut().find(|s| s.id == entry.id) {
        entry.name.clone_from(&previous.name);
        entry.billing_plan.clone_from(&previous.billing_plan);
        *previous = entry;
    } else {
        saved.push(entry);
    }
}

fn summaries(tool: Tool, saved: &[Entry], active: &[Entry]) -> Vec<Summary> {
    let mut rows = Vec::new();
    for entry in active {
        let existing = saved.iter().find(|s| s.id == entry.id);
        let mut row = entry.summary(tool, true, existing.is_some());
        if let Some(saved) = existing {
            row.name.clone_from(&saved.name);
            if saved.billing_plan.is_some() {
                row.plan_label.clone_from(&saved.billing_plan);
            }
        }
        rows.push(row);
    }
    for entry in saved {
        if !active.iter().any(|a| a.id == entry.id) {
            rows.push(entry.summary(tool, false, true));
        }
    }
    rows
}

impl Accounts {
    pub(crate) async fn run(&self, action: Action) -> Result<Vec<Summary>> {
        self.commit(action, None).await
    }

    async fn commit(
        &self,
        action: Action,
        login: Option<(Vec<String>, Entry)>,
    ) -> Result<Vec<Summary>> {
        let _lock = storage::lock(&self.vault.with_extension("lock"))?;
        self.check_store()?;
        let mut saved = storage::load(&self.vault)?;
        self.recover_profile(&saved)?;
        let live = Snapshot::read(self)?;
        let mut active = live.entries(self.tool)?;
        let console = self.console_account().await?;
        if let Some(account) = &console {
            active.insert(0, account.clone());
        }
        let mut target = None;
        match action {
            Action::List => return Ok(summaries(self.tool, &saved, &active)),
            Action::Login {} => {
                let (previous, entry) = login.ok_or(Failure::LoginFailed)?;
                if active.iter().map(|a| &a.id).ne(previous.iter()) {
                    return Err(Failure::Conflict);
                }
                upsert(&mut saved, entry.clone());
                target = Some(entry);
            }
            Action::Connect { provider, key } => {
                if self.tool != Tool::Opencode || key.len() > 65536 {
                    return Err(Failure::InvalidFile);
                }
                let entry =
                    format::opencode(&provider, &serde_json::json!({"type":"api","key":key}))?;
                upsert(&mut saved, entry.clone());
                target = Some(entry);
            }
            Action::Import { json } => {
                if json.len() > 1024 * 1024 {
                    return Err(Failure::InvalidFile);
                }
                let incoming =
                    format::entries(self.tool, &format::object(json.as_bytes())?, None, true)?;
                for entry in incoming {
                    // Reimporting an older backup must never roll back an active refresh token.
                    let current = active.iter().find(|a| {
                        a.id == entry.id
                            || (self.tool == Tool::ClaudeCode
                                && a.data["accessToken"] == entry.data["accessToken"])
                    });
                    upsert(&mut saved, current.cloned().unwrap_or(entry));
                }
            }
            Action::Save { id } => {
                let entry = active
                    .iter()
                    .find(|a| a.id == id)
                    .ok_or(Failure::Conflict)?;
                upsert(&mut saved, entry.clone());
            }
            Action::Switch { id } => {
                let entry = saved
                    .iter()
                    .find(|a| a.id == id)
                    .ok_or(Failure::Missing)?
                    .clone();
                if active.iter().any(|a| a.id == id) {
                    return Ok(summaries(self.tool, &saved, &active));
                }
                target = Some(entry);
            }
            Action::Rename { id, name } => {
                let name = name.trim();
                if name.is_empty() || name.chars().count() > 80 || name.contains(char::is_control) {
                    return Err(Failure::InvalidName);
                }
                let entry = saved
                    .iter_mut()
                    .find(|a| a.id == id)
                    .ok_or(Failure::Missing)?;
                entry.name = name.to_owned();
            }
            Action::Remove { id } => {
                let index = saved
                    .iter()
                    .position(|a| a.id == id)
                    .ok_or(Failure::Missing)?;
                saved.remove(index);
            }
        }
        if let Some(entry) = &target {
            for current in active
                .iter()
                .filter(|a| a.provider == entry.provider && a.id != entry.id)
            {
                upsert(&mut saved, current.clone());
            }
        }
        // The CLI file is the source of truth after a crash. Commit the old login
        // before touching it, so an interrupted switch can always be retried.
        storage::save(&self.vault, &saved)?;
        if let Some(entry) = target {
            if self.tool == Tool::Opencode && console::is_console(&entry) {
                self.select_console(console.as_ref(), &entry).await?;
            } else {
                live.activate(self, &entry)?;
            }
            let mut selected = Snapshot::read(self)?.entries(self.tool)?;
            if let Some(account) = self.console_account().await? {
                selected.insert(0, account);
            }
            return Ok(summaries(self.tool, &saved, &selected));
        }
        Ok(summaries(self.tool, &saved, &active))
    }
}
