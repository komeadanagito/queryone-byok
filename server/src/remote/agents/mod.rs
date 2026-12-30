//! Coordinates local CLI agent drivers (Claude Code, Codex, Antigravity, OpenCode) for phone remote control.
pub(super) mod acp;
pub(super) mod claude;
pub(super) mod codex;
mod opencode;
pub(super) mod process;
mod prompt;
pub(super) mod rewind;
pub(super) mod terminal;
pub(super) use prompt::Prompt;

use std::{
    cell::Cell,
    collections::{BTreeMap, HashMap},
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};

use parking_lot::Mutex;
use serde::Serialize;
use serde_json::{json, Value};
use tokio::sync::{mpsc, watch};

use crate::{Error, Result};

use super::{
    checkpoint::{self, TurnCheckpoint},
    sessions::Verdict,
    transcript::{AskedItem, Row, Transcript},
};

const REFRESH_INTERVAL: Duration = Duration::from_secs(4);
const HISTORY_INTERVAL: Duration = Duration::from_millis(250);

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum AgentKind {
    ClaudeCode,
    Codex,
    Antigravity,
    Opencode,
}

impl AgentKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude_code",
            Self::Codex => "codex",
            Self::Antigravity => "antigravity",
            Self::Opencode => "opencode",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "claude" | "claude_code" => Some(Self::ClaudeCode),
            "opencode" => Some(Self::Opencode),
            "codex" => Some(Self::Codex),
            "antigravity" | "agy" => Some(Self::Antigravity),
            _ => None,
        }
    }

    pub fn prefix(self) -> &'static str {
        match self {
            Self::ClaudeCode => "claude:",
            Self::Codex => "codex:",
            Self::Antigravity => "antigravity:",
            Self::Opencode => "opencode:",
        }
    }

    pub fn parse_session_id(session_id: &str) -> Option<(Self, &str)> {
        for kind in [
            Self::ClaudeCode,
            Self::Codex,
            Self::Antigravity,
            Self::Opencode,
        ] {
            if let Some(rest) = session_id.strip_prefix(kind.prefix()) {
                return Some((kind, rest));
            }
        }
        None
    }

    pub fn format_session_id(self, raw_id: &str) -> String {
        format!("{}{raw_id}", self.prefix())
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct AgentAvailability {
    pub id: &'static str,
    pub available: bool,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct AgentSessionSummary {
    pub id: String,
    pub agent: AgentKind,
    pub workspace: String,
    pub title: String,
    pub state: &'static str,
    pub updated_ms: i64,
}

#[derive(Clone, Debug)]
pub(crate) struct AgentChatSnapshot {
    pub rows: Vec<Row>,
    pub status: Value,
    pub mode: Option<String>,
    pub model: Option<String>,
    pub(super) selected_model: Option<super::models::Model>,
    pub effort: Option<String>,
    pub open: bool,
    pub checkpoint_rev: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum TurnOutcome {
    Completed,
    Failed,
}

pub(crate) struct AgentSessionState {
    pub(super) last_outcome: Option<TurnOutcome>,
    pub id: String,
    pub agent: AgentKind,
    pub workspace: String,
    pub title: String,
    pub updated_ms: i64,
    pub transcript: Transcript,
    pub mode: Option<String>,
    pub model: Option<String>,
    pub effort: Option<String>,
    pub open: bool,
    observing_codex: bool,
    observed_effort: Option<String>,
    codex_queue: Vec<Value>,
    agy_progress: acp::progress::Progress,
    pub(super) selected_model: Option<super::models::Model>,
    pub available_models: Vec<Value>,
    pub available_modes: Vec<Value>,
    pub available_efforts: Vec<Value>,
    acp_confirmed: acp::ConfirmedSettings,
    pub model_config_id: Option<String>,
    pub thought_config_id: Option<String>,
    pub pending_responders: HashMap<String, mpsc::UnboundedSender<Verdict>>,
    pub pending_checkpoint: Option<TurnCheckpoint>,
    restored: Option<rewind::Boundary>,
    pub(super) claude_stream: claude::StreamState,
    capturing: Arc<AtomicBool>,
    pub checkpoint_rev: Arc<AtomicU64>,
    pub notify: watch::Sender<u64>,
    overview: Option<watch::Sender<u64>>,
    phase: Cell<Option<(super::activity::Phase, &'static str)>>,
    #[cfg(test)]
    pub(super) snapshots: Cell<usize>,
}

impl AgentSessionState {
    pub fn new(id: String, agent: AgentKind, workspace: String, title: String) -> Self {
        Self {
            id,
            agent,
            workspace,
            title,
            updated_ms: now_ms(),
            last_outcome: None,
            transcript: Transcript::default(),
            mode: None,
            model: None,
            effort: None,
            open: false,
            observing_codex: false,
            observed_effort: None,
            codex_queue: Vec::new(),
            agy_progress: Default::default(),
            selected_model: None,
            available_models: Vec::new(),
            available_modes: Vec::new(),
            available_efforts: Vec::new(),
            acp_confirmed: Default::default(),
            model_config_id: None,
            thought_config_id: None,
            pending_responders: HashMap::new(),
            pending_checkpoint: None,
            restored: None,
            claude_stream: claude::StreamState::default(),
            capturing: Arc::default(),
            checkpoint_rev: Arc::new(AtomicU64::new(0)),
            notify: watch::channel(0).0,
            overview: None,
            phase: Cell::default(),
            #[cfg(test)]
            snapshots: Cell::default(),
        }
    }

    pub(super) fn activity(&self) -> &'static str {
        let Some(row) = self.transcript.rows().last() else {
            return "think";
        };
        match row.kind() {
            "todos" => "plan",
            "tool" if !matches!(row.status(), Some("completed" | "done" | "error")) => {
                row.tool().map_or("tool", |tool| tool.kind)
            }
            _ => "think",
        }
    }

    pub fn bump(&self) {
        self.notify
            .send_modify(|version| *version = version.wrapping_add(1));
        // A background approval must wake every tab, but streaming text should
        // only wake subscribers of the open thread.
        if let Some(overview) = &self.overview {
            let next = super::activity::Row::local(self).map(|row| (row.phase, self.activity()));
            if self.phase.replace(next) != next {
                overview.send_modify(|version| *version = version.wrapping_add(1));
            }
        }
    }

    pub fn record_first_checkpoint(&mut self, baseline: TurnCheckpoint) {
        // A driver can settle the first turn before it returns a new session id.
        self.set_pending_checkpoint(baseline);
        if self.transcript.running().is_none() {
            self.finalize_pending_checkpoint();
        }
    }

    pub fn set_pending_checkpoint(&mut self, baseline: TurnCheckpoint) {
        self.pending_checkpoint = Some(baseline);
        self.checkpoint_rev.fetch_add(1, Ordering::Relaxed);
        self.bump();
    }

    pub fn cancel_turn(&mut self) {
        self.finish_turn(None);
        self.last_outcome = None;
    }

    pub fn finish_turn(&mut self, error: Option<String>) {
        // Imported history and never-started sessions are idle too. Only a live
        // turn with an actual settlement can produce a terminal activity.
        self.last_outcome = self.transcript.running().map(|_| {
            if error.is_some() {
                TurnOutcome::Failed
            } else {
                TurnOutcome::Completed
            }
        });
        self.pending_responders.clear();
        self.claude_stream.reset();
        self.transcript.finish_turn(error);
        self.updated_ms = now_ms();
        self.finalize_pending_checkpoint();
        self.bump();
    }

    fn finalize_pending_checkpoint(&mut self) {
        let Some(baseline) = self.pending_checkpoint.take() else {
            return;
        };
        let workspace = self.workspace.clone();
        let session_id = self.id.clone();
        let notify = self.notify.clone();
        let rev = Arc::clone(&self.checkpoint_rev);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            let capturing = self.capturing.clone();
            capturing.store(true, Ordering::Release);
            handle.spawn(async move {
                match checkpoint::capture_after(
                    std::path::Path::new(&workspace),
                    &session_id,
                    baseline,
                )
                .await
                {
                    Ok(_) => {
                        rev.fetch_add(1, Ordering::Relaxed);
                    }
                    Err(error) => {
                        tracing::debug!(%error, session_id, "capture after-turn checkpoint failed");
                    }
                }
                capturing.store(false, Ordering::Release);
                notify.send_modify(|rev| *rev = rev.wrapping_add(1));
            });
        }
    }

    pub(super) fn external_codex_running(&self) -> bool {
        self.observing_codex && !self.rewound() && self.transcript.running().is_some()
    }

    pub(super) fn ready_for_external_codex(&self) -> bool {
        self.observing_codex
            && !self.rewound()
            && self.pending_responders.is_empty()
            && !self.capturing.load(Ordering::Acquire)
    }

    pub(super) fn busy(&self) -> bool {
        self.state_label() != "idle" || self.capturing.load(Ordering::Acquire)
    }

    pub fn state_label(&self) -> &'static str {
        if !self.pending_responders.is_empty() {
            "waiting"
        } else if self.transcript.running().is_some() || self.agy_progress.running {
            "running"
        } else {
            "idle"
        }
    }

    pub fn snapshot(&mut self) -> AgentChatSnapshot {
        self.snapshot_after(&[]).1
    }

    pub(in crate::remote) fn snapshot_after(
        &mut self,
        previous: &[Row],
    ) -> (usize, AgentChatSnapshot) {
        #[cfg(test)]
        self.snapshots.set(self.snapshots.get() + 1);
        self.transcript.flush_markdown();
        let mut status = self.visible_status();
        if self.external_codex_running() {
            status["externalRunning"] = Value::Bool(true);
            if let Some(turn) = self.transcript.running().filter(|turn| !turn.is_empty()) {
                status["externalTurnId"] = json!(turn);
            }
        }
        if !self.rewound() && !self.codex_queue.is_empty() {
            status["codexQueue"] = json!(self.codex_queue);
        }
        let rows = self.visible_rows();
        let mut plan = None;
        if self.transcript.running().is_none() && self.restored.is_none() {
            if let Some([cached, input, output]) = self.agy_progress.usage {
                let logged = cached.saturating_add(input).saturating_add(output);
                let total = if self.agy_progress.running {
                    logged
                } else {
                    status["context"]["used"].as_u64().unwrap_or(logged)
                };
                status["context"]["used"] = json!(total);
                // ACP can include steps after the last logged response. Never inflate its window.
                if logged <= total {
                    let mut parts = vec![
                        ("Cached input", cached),
                        ("New input", input),
                        ("Output", output),
                    ];
                    if logged < total {
                        parts.push(("Other", total - logged));
                    }
                    status["context"]["categories"] = json!(parts);
                }
            }
            if self.agy_progress.running {
                status["running"] = Value::Bool(true);
                status["externalRunning"] = Value::Bool(true);
            }
            if !self.agy_progress.todos.is_empty()
                && rows
                    .iter()
                    .rev()
                    .take_while(|r| r.kind() != "human")
                    .find(|r| !r.todos().is_empty())
                    .is_none_or(|row| row.todos() != self.agy_progress.todos)
            {
                plan = Some(Row::external_plan(self.agy_progress.todos.clone()));
            }
        }
        let visible = rows.iter().chain(plan.as_ref());
        let from = visible
            .clone()
            .zip(previous)
            .take_while(|(a, b)| a == b)
            .count();
        (
            from,
            AgentChatSnapshot {
                rows: visible.skip(from).cloned().collect(),
                status,
                mode: self.mode.clone(),
                model: self.model.clone(),
                selected_model: self.selected_model.clone(),
                effort: self.effort.clone().or_else(|| {
                    if self.observing_codex && self.selected_model.is_none() {
                        self.observed_effort.clone()
                    } else {
                        None
                    }
                }),
                open: self.open,
                checkpoint_rev: self.checkpoint_rev.load(Ordering::Relaxed),
            },
        )
    }

    pub fn push_approval(&mut self, item: AskedItem, responder: mpsc::UnboundedSender<Verdict>) {
        self.pending_responders.insert(item.id.clone(), responder);
        self.transcript.push_asked(item);
        self.updated_ms = now_ms();
        self.bump();
    }

    pub fn resolve_approval(&mut self, id: &str, verdict: Verdict) -> bool {
        let Some(tx) = self.pending_responders.remove(id) else {
            return false;
        };
        self.transcript.resolve_asked(id);
        self.updated_ms = now_ms();
        self.bump();
        tx.send(verdict).is_ok()
    }
}

pub(crate) type SharedSession = Arc<Mutex<AgentSessionState>>;

#[derive(Clone)]
pub(crate) struct AgentHub {
    inner: Arc<HubInner>,
}

struct HubInner {
    quotas: Mutex<BTreeMap<&'static str, super::HudQuota>>,
    enabled: bool,
    sessions: Mutex<BTreeMap<String, SharedSession>>,
    discovered: Mutex<HashMap<AgentKind, Vec<AgentSessionSummary>>>,
    overview_tx: watch::Sender<u64>,
    claude: claude::ClaudeDriver,
    codex: codex::CodexDriver,
    antigravity: acp::AcpDriver,
    opencode: acp::AcpDriver,
    opencode_catalog: opencode::Catalog,
}

#[cfg(test)]
impl Default for AgentHub {
    fn default() -> Self {
        Self::new()
    }
}

impl AgentHub {
    pub(super) fn quotas(&self) -> BTreeMap<&'static str, super::HudQuota> {
        self.inner.quotas.lock().clone()
    }
    pub(super) fn publish_quota(&self, key: &'static str, quota: super::HudQuota) -> bool {
        let mut cache = self.inner.quotas.lock();
        if cache.get(key) == Some(&quota) {
            return false;
        }
        cache.insert(key, quota);
        drop(cache);
        self.bump_overview();
        true
    }
    pub fn with_store(store: crate::store::Store) -> Self {
        Self::with_enabled(true, Some(store))
    }

    #[cfg(test)]
    pub fn new() -> Self {
        Self::with_enabled(true, None)
    }

    #[cfg(test)]
    pub fn disabled() -> Self {
        Self::with_enabled(false, None)
    }

    fn with_enabled(enabled: bool, store: Option<crate::store::Store>) -> Self {
        let (overview_tx, _) = watch::channel(0);
        Self {
            inner: Arc::new(HubInner {
                quotas: Mutex::default(),
                enabled,
                sessions: Mutex::new(BTreeMap::new()),
                discovered: Mutex::default(),
                overview_tx,
                claude: claude::ClaudeDriver::default(),
                codex: codex::CodexDriver::default(),
                antigravity: acp::AcpDriver::new(store),
                opencode: acp::AcpDriver::opencode(),
                opencode_catalog: opencode::Catalog::default(),
            }),
        }
    }

    pub fn subscribe_overview(&self) -> watch::Receiver<u64> {
        self.inner.overview_tx.subscribe()
    }

    pub async fn availability(&self) -> Vec<AgentAvailability> {
        if !self.inner.enabled {
            return Vec::new();
        }
        vec![
            AgentAvailability {
                id: AgentKind::ClaudeCode.as_str(),
                available: self.inner.claude.is_available(),
            },
            AgentAvailability {
                id: AgentKind::Codex.as_str(),
                available: self.inner.codex.is_available(),
            },
            AgentAvailability {
                id: AgentKind::Opencode.as_str(),
                available: self.inner.opencode.is_available().await,
            },
            AgentAvailability {
                id: AgentKind::Antigravity.as_str(),
                available: self.inner.antigravity.is_available().await,
            },
        ]
    }

    pub fn bump_overview(&self) {
        self.inner
            .overview_tx
            .send_modify(|version| *version = version.wrapping_add(1));
    }

    fn acp_driver(&self, kind: AgentKind) -> &acp::AcpDriver {
        if kind == AgentKind::Opencode {
            &self.inner.opencode
        } else {
            &self.inner.antigravity
        }
    }

    pub async fn shutdown(&self) {
        tokio::join!(
            self.inner.claude.shutdown(),
            self.inner.codex.shutdown(),
            self.inner.antigravity.shutdown(),
            self.inner.opencode.shutdown(),
        );
    }

    pub async fn follow(&self) {
        if !self.inner.enabled {
            return std::future::pending().await;
        }
        // T3 ProviderRegistry.refreshOneSource publishes each independent driver
        // as it becomes ready. Dropping the workspace cancels all three loops.
        tokio::join!(
            self.follow_agent(AgentKind::ClaudeCode),
            self.follow_agent(AgentKind::Codex),
            self.inner.codex.follow_history(),
            self.inner.codex.follow_queues(),
            self.inner.claude.follow_history(self),
            self.follow_agent(AgentKind::Antigravity),
            self.follow_agent(AgentKind::Opencode),
            acp::progress::follow(self),
        );
    }

    async fn follow_agent(&self, kind: AgentKind) {
        if kind == AgentKind::ClaudeCode {
            let inner = Arc::clone(&self.inner);
            let _ = self
                .inner
                .claude
                .effort_choices_cached(Some(Arc::new(move || {
                    for session in inner.sessions.lock().values() {
                        let guard = session.lock();
                        if guard.agent == AgentKind::ClaudeCode {
                            guard.bump();
                        }
                    }
                })));
        }
        let mut installed = None;
        loop {
            let (available, rows) = match kind {
                AgentKind::ClaudeCode => (
                    self.inner.claude.is_available(),
                    self.inner.claude.list_sessions().await,
                ),
                AgentKind::Codex => (
                    self.inner.codex.is_available(),
                    self.inner.codex.list_sessions().await,
                ),
                AgentKind::Opencode => (
                    self.inner.opencode.is_available().await,
                    self.inner.opencode.list_sessions().await,
                ),
                AgentKind::Antigravity => (
                    self.inner.antigravity.is_available().await,
                    self.inner.antigravity.list_sessions().await,
                ),
            };
            let changed = {
                let mut discovered = self.inner.discovered.lock();
                let changed = discovered.get(&kind) != Some(&rows);
                if changed {
                    discovered.insert(kind, rows);
                }
                changed
            };
            if installed.replace(available) != Some(available) || changed {
                self.bump_overview();
            }
            tokio::time::sleep(REFRESH_INTERVAL).await;
        }
    }

    pub(super) fn discovering(&self) -> Vec<&'static str> {
        let discovered = self.inner.discovered.lock();
        [
            AgentKind::ClaudeCode,
            AgentKind::Codex,
            AgentKind::Antigravity,
            AgentKind::Opencode,
        ]
        .into_iter()
        .filter(|kind| self.inner.enabled && !discovered.contains_key(kind))
        .map(AgentKind::as_str)
        .collect()
    }

    pub fn summaries(&self) -> Vec<AgentSessionSummary> {
        let mut by_id: BTreeMap<String, AgentSessionSummary> = BTreeMap::new();
        for item in self.inner.discovered.lock().values().flatten() {
            // Codex lists multiple rollouts for the same conversation.
            if by_id
                .get(&item.id)
                .is_none_or(|known| item.updated_ms > known.updated_ms)
            {
                by_id.insert(item.id.clone(), item.clone());
            }
        }
        for (id, shared) in self.inner.sessions.lock().iter() {
            let guard = shared.lock();
            if guard.observing_codex && guard.notify.receiver_count() == 0 && by_id.contains_key(id)
            {
                continue;
            }
            by_id.insert(
                id.clone(),
                AgentSessionSummary {
                    id: id.clone(),
                    agent: guard.agent,
                    workspace: guard.workspace.clone(),
                    title: guard.title.clone(),
                    state: guard.state_label(),
                    updated_ms: guard.updated_ms,
                },
            );
        }
        for item in by_id.values_mut() {
            if item.agent == AgentKind::Antigravity
                && item.state == "idle"
                && self.inner.antigravity.external_running(&item.id)
            {
                item.state = "running";
            }
        }
        by_id.into_values().collect()
    }

    pub fn workspaces(&self) -> Vec<String> {
        let mut set = std::collections::BTreeSet::new();
        for item in self.summaries() {
            if !item.workspace.is_empty() {
                set.insert(item.workspace);
            }
        }
        if let Ok(cwd) = std::env::current_dir() {
            set.insert(cwd.to_string_lossy().into_owned());
        }
        set.into_iter().collect()
    }

    pub fn get_or_create_session(
        &self,
        id: &str,
        agent: AgentKind,
        workspace: String,
        title: String,
    ) -> SharedSession {
        self.session_or_insert(id, || {
            AgentSessionState::new(id.to_owned(), agent, workspace, title)
        })
    }

    fn session_or_insert(
        &self,
        id: &str,
        create: impl FnOnce() -> AgentSessionState,
    ) -> SharedSession {
        let mut guard = self.inner.sessions.lock();
        if let Some(existing) = guard.get(id) {
            return Arc::clone(existing);
        }
        let mut session = create();
        session.overview = Some(self.inner.overview_tx.clone());
        let shared = Arc::new(Mutex::new(session));
        guard.insert(id.to_owned(), Arc::clone(&shared));
        shared
    }

    pub(super) fn local_sessions(&self) -> Vec<SharedSession> {
        self.inner.sessions.lock().values().cloned().collect()
    }

    pub fn get_session(&self, id: &str) -> Option<SharedSession> {
        self.inner.sessions.lock().get(id).cloned()
    }

    async fn wait_for_discovery(&self, kind: AgentKind, target: &str) -> Result<()> {
        let mut updates = self.subscribe_overview();
        tokio::time::timeout(Duration::from_secs(30), async {
            while !self.inner.discovered.lock().contains_key(&kind) {
                if updates.changed().await.is_err() {
                    break;
                }
            }
        })
        .await
        .map_err(|_| {
            Error::Provider(format!(
                "{} project discovery timed out for {target}",
                kind.as_str()
            ))
        })?;
        Ok(())
    }

    pub async fn attach(&self, session_id: &str) -> Result<SharedSession> {
        let (kind, raw_id) = AgentKind::parse_session_id(session_id)
            .ok_or_else(|| Error::Config(format!("unknown agent session id: {session_id}")))?;
        // A deep link can arrive before session/list. Loading ACP with "." would bind
        // the conversation to the server directory instead of the original project.
        if self.inner.enabled
            && matches!(kind, AgentKind::Opencode | AgentKind::Antigravity)
            && self.get_session(session_id).is_none()
        {
            self.wait_for_discovery(kind, session_id).await?;
        }
        let discovered = self
            .inner
            .discovered
            .lock()
            .get(&kind)
            .into_iter()
            .flatten()
            .find(|item| item.id == session_id)
            .cloned();
        let shared = self.session_or_insert(session_id, || {
            let mut state =
                AgentSessionState::new(session_id.to_owned(), kind, String::new(), String::new());
            if let Some(summary) = discovered {
                state.workspace = summary.workspace;
                state.title = summary.title;
                if summary.updated_ms > 0 {
                    state.updated_ms = summary.updated_ms;
                }
            }
            state
        });
        // The isolated protocol fixture owns its sessions. Never spawn a CLI
        // from the developer's PATH while attaching to an in-memory test chat.
        if !self.inner.enabled {
            shared.lock().open = true;
        } else {
            match kind {
                AgentKind::ClaudeCode => self.inner.claude.attach(raw_id, &shared).await?,
                AgentKind::Codex => self.inner.codex.attach(raw_id, &shared).await?,
                AgentKind::Antigravity => self.inner.antigravity.attach(raw_id, &shared).await?,
                AgentKind::Opencode => self.inner.opencode.attach(raw_id, &shared).await?,
            }
        }
        self.prepare_efforts(kind).await;
        rewind::hydrate(&shared).await?;
        Ok(shared)
    }

    pub(super) async fn create_and_send(
        &self,
        agent: AgentKind,
        workspace: &str,
        prompt: Prompt<'_>,
        model: Option<&str>,
        mode: Option<&str>,
        effort: Option<&str>,
    ) -> Result<SharedSession> {
        let shared = match agent {
            AgentKind::ClaudeCode => {
                self.inner
                    .claude
                    .create_and_send(self, workspace, prompt, model, mode, effort)
                    .await?
            }
            AgentKind::Codex => {
                self.inner
                    .codex
                    .create_and_send(self, workspace, prompt, model, mode, effort)
                    .await?
            }
            AgentKind::Antigravity | AgentKind::Opencode => {
                self.acp_driver(agent)
                    .create_and_send(self, workspace, prompt, model, mode, effort)
                    .await?
            }
        };
        self.bump_overview();
        Ok(shared)
    }

    pub(super) async fn queue_external_codex(
        &self,
        session_id: &str,
        prompt: Prompt<'_>,
    ) -> Result<bool> {
        let Some((AgentKind::Codex, raw_id)) = AgentKind::parse_session_id(session_id) else {
            return Ok(false);
        };
        let shared = self
            .get_session(session_id)
            .ok_or_else(|| Error::Config(format!("session not attached: {session_id}")))?;
        self.inner
            .codex
            .queue_if_external(raw_id, &shared, prompt)
            .await
    }

    pub(super) async fn send(
        &self,
        session_id: &str,
        prompt: Prompt<'_>,
        model: Option<&str>,
        mode: Option<&str>,
        effort: Option<&str>,
    ) -> Result<()> {
        let (kind, raw_id) = AgentKind::parse_session_id(session_id)
            .ok_or_else(|| Error::Config(format!("unknown agent session id: {session_id}")))?;
        let shared = self
            .get_session(session_id)
            .ok_or_else(|| Error::Config(format!("session not attached: {session_id}")))?;
        match kind {
            AgentKind::ClaudeCode => {
                self.inner
                    .claude
                    .send(self, raw_id, &shared, prompt, model, mode, effort)
                    .await
            }
            AgentKind::Codex => {
                self.inner
                    .codex
                    .send(self, raw_id, &shared, prompt, model, mode, effort)
                    .await
            }
            AgentKind::Antigravity | AgentKind::Opencode => {
                self.acp_driver(kind)
                    .send(self, raw_id, &shared, prompt, model, mode, effort)
                    .await
            }
        }
    }

    pub async fn stop(&self, session_id: &str) -> Result<()> {
        let (kind, raw_id) = AgentKind::parse_session_id(session_id)
            .ok_or_else(|| Error::Config(format!("unknown agent session id: {session_id}")))?;
        match kind {
            AgentKind::ClaudeCode => self.inner.claude.stop(raw_id).await,
            AgentKind::Codex => self.inner.codex.stop(raw_id).await,
            AgentKind::Antigravity => self.inner.antigravity.stop(raw_id).await,
            AgentKind::Opencode => self.inner.opencode.stop(raw_id).await,
        }
    }

    pub fn respond(&self, session_id: &str, interaction_id: &str, verdict: Verdict) -> bool {
        let Some(shared) = self.get_session(session_id) else {
            return false;
        };
        let ok = shared.lock().resolve_approval(interaction_id, verdict);
        if ok {
            self.bump_overview();
        }
        ok
    }

    pub(super) async fn model_choices(
        &self,
        models: &super::models::Models,
        agent: AgentKind,
        session: Option<&str>,
        draft_workspace: Option<&str>,
    ) -> Result<Vec<super::models::Model>> {
        if agent == AgentKind::Antigravity && session.is_none() {
            return models.antigravity_models().await;
        }
        if let Some(configured) = models.agent_models(agent).await? {
            return Ok(configured);
        }
        if agent == AgentKind::Opencode && self.inner.enabled {
            if let Some(root) = draft_workspace {
                // A fresh OpenCode install migrates its database during the first ACP startup.
                // Launching the catalog process concurrently can fail with SQLITE_BUSY.
                self.wait_for_discovery(agent, "model menu").await?;
                let executable = process::resolve_executable("opencode")
                    .ok_or_else(|| Error::Config("OpenCode CLI is not installed".into()))?;
                return self.inner.opencode_catalog.list(&executable, root).await;
            }
        }
        let items = match agent {
            AgentKind::ClaudeCode if self.inner.enabled => self.inner.claude.model_list().await?,
            AgentKind::Codex => return self.inner.codex.model_list().await,
            _ => self.menu_items(agent, session, "model"),
        };
        Ok(items
            .into_iter()
            .filter_map(|item| {
                let id = item["id"].as_str()?;
                if agent == AgentKind::Opencode {
                    return opencode::native_choice(id, item["label"].as_str());
                }
                let label = item["label"].as_str().unwrap_or(id);
                let name = item["name"].as_str().unwrap_or(id);
                Some(super::models::Model::named(
                    id.into(),
                    label.into(),
                    name.into(),
                ))
            })
            .collect())
    }

    pub(super) async fn prepare_efforts(&self, agent: AgentKind) {
        if self.inner.enabled && agent == AgentKind::Codex {
            self.inner.codex.load_catalog().await;
        }
    }

    // Observed terminal sessions carry a model ID but no explicit model selection.
    pub(super) fn codex_effort_model(
        &self,
        session: Option<&str>,
        selected: Option<&super::models::Model>,
    ) -> Option<super::models::Model> {
        if let Some(model) = selected {
            return if model.native_effort {
                Some(model.clone())
            } else {
                self.inner.codex.catalog_model(Some(&model.id))
            };
        }
        let id = session
            .and_then(|id| self.get_session(id))
            .and_then(|s| s.lock().model.clone());
        self.inner.codex.catalog_model(id.as_deref())
    }

    /// Synchronous effort choices for the 40ms publish loop; never spawns blocking probes inline.
    pub(super) fn effort_choices_now(
        &self,
        agent: AgentKind,
        session: Option<&str>,
        selected: Option<&super::models::Model>,
    ) -> Vec<Value> {
        if agent == AgentKind::ClaudeCode && self.inner.enabled {
            let inner = Arc::clone(&self.inner);
            return self
                .inner
                .claude
                .effort_choices_cached(Some(Arc::new(move || {
                    for shared in inner.sessions.lock().values() {
                        let guard = shared.lock();
                        if guard.agent == AgentKind::ClaudeCode {
                            guard.bump();
                        }
                    }
                })));
        }
        let codex;
        let selected = if agent == AgentKind::Codex {
            codex = self.codex_effort_model(session, selected);
            codex.as_ref()
        } else {
            selected
        };
        if agent == AgentKind::Codex || (agent == AgentKind::Antigravity && session.is_none()) {
            return selected
                .into_iter()
                .flat_map(|model| &model.effort.choices)
                .map(|(id, label)| json!({"id":id,"label":label}))
                .collect();
        }
        self.menu_items(agent, session, "effort")
    }

    pub(super) async fn effort_choices(
        &self,
        agent: AgentKind,
        session: Option<&str>,
        selected: Option<&super::models::Model>,
    ) -> Vec<Value> {
        if agent == AgentKind::ClaudeCode && self.inner.enabled {
            return self.inner.claude.effort_choices().await;
        }
        self.effort_choices_now(agent, session, selected)
    }

    pub fn menu_items(&self, agent: AgentKind, session_id: Option<&str>, kind: &str) -> Vec<Value> {
        let session_items = session_id.and_then(|id| {
            let shared = self.get_session(id)?;
            let guard = shared.lock();
            match kind {
                "mode" if !guard.available_modes.is_empty() => Some(guard.available_modes.clone()),
                "model" if !guard.available_models.is_empty() => {
                    Some(guard.available_models.clone())
                }
                "effort" if !guard.available_efforts.is_empty() => {
                    Some(guard.available_efforts.clone())
                }
                _ => None,
            }
        });
        if let Some(items) = session_items {
            return items;
        }
        match (agent, kind) {
            (AgentKind::ClaudeCode, "mode") => vec![
                json!({"id": "default", "name": "Default"}),
                json!({"id": "acceptEdits", "name": "Accept Edits"}),
                json!({"id": "plan", "name": "Plan"}),
                json!({"id": "bypassPermissions", "name": "Bypass Permissions"}),
            ],
            (AgentKind::Codex, "mode") => vec![
                json!({"id": "on-request", "name": "Ask on Request"}),
                json!({"id": "never", "name": "Full Access (Auto)"}),
                json!({"id": "plan", "name": "Plan"}),
            ],
            (AgentKind::Opencode, "mode") => vec![
                json!({"id": "build", "name": "Build"}),
                json!({"id": "plan", "name": "Plan"}),
            ],
            (AgentKind::Antigravity, "mode") => vec![
                json!({"id": "default", "name": "Default"}),
                json!({"id": "auto", "name": "Auto"}),
                json!({"id": "plan", "name": "Plan"}),
            ],
            _ => Vec::new(),
        }
    }
}

pub(super) fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn activity_changes_wake_sidebar_once_per_action() {
        let mut session =
            AgentSessionState::new("id".into(), AgentKind::Codex, String::new(), String::new());
        let (tx, mut rx) = watch::channel(0);
        session.overview = Some(tx);
        session.transcript.start_turn("turn".into());
        session.bump();
        rx.borrow_and_update();
        session.transcript.used(
            ToolView {
                kind: "edit",
                ..Default::default()
            },
            vec![],
            None,
        );
        session.bump();
        assert!(rx.has_changed().unwrap());
        rx.borrow_and_update();
        session.bump();
        assert!(!rx.has_changed().unwrap());
    }
    use crate::remote::transcript::ToolView;

    #[tokio::test]
    async fn native_opencode_menu_waits_for_database_initialization_then_reports_invalid_workspace()
    {
        let home = tempfile::tempdir().unwrap();
        let url = format!("sqlite://{}", home.path().join("state.db").display());
        let store = crate::store::Store::connect(&url).await.unwrap();
        let models = crate::remote::models::Models::new(store, None);
        let hub = AgentHub::new();
        let menu = hub.model_choices(&models, AgentKind::Opencode, None, Some("missing"));
        tokio::pin!(menu);
        let brief = Duration::from_millis(150);
        assert!(
            tokio::time::timeout(brief, &mut menu).await.is_err(),
            "the model CLI must not race the first ACP database migration"
        );
        hub.inner
            .discovered
            .lock()
            .insert(AgentKind::Opencode, vec![]);
        hub.bump_overview();
        let error = tokio::time::timeout(Duration::from_secs(2), menu)
            .await
            .unwrap()
            .unwrap_err();
        assert!(
            error.to_string().contains("workspace") || error.to_string().contains("not installed")
        );
    }

    #[test]
    fn older_rollouts_cannot_hide_a_running_conversation_in_the_sidebar() {
        let hub = AgentHub::new();
        let row = |state, updated_ms| AgentSessionSummary {
            id: "codex:t".into(),
            agent: AgentKind::Codex,
            workspace: "/repo".into(),
            title: "chat".into(),
            state,
            updated_ms,
        };
        for rows in [
            vec![row("running", 2), row("idle", 1)],
            vec![row("idle", 1), row("running", 2)],
        ] {
            hub.inner.discovered.lock().insert(AgentKind::Codex, rows);
            let chats = hub.summaries();
            assert_eq!(chats.len(), 1);
            assert_eq!(chats[0].state, "running");
        }
    }

    #[test]
    fn session_id_prefixes_roundtrip_all_three_agents() {
        for kind in [
            AgentKind::ClaudeCode,
            AgentKind::Codex,
            AgentKind::Antigravity,
            AgentKind::Opencode,
        ] {
            let formatted = kind.format_session_id("abc-123");
            assert_eq!(
                AgentKind::parse_session_id(&formatted),
                Some((kind, "abc-123"))
            );
        }
        assert_eq!(AgentKind::parse_session_id("plain-cursor-uuid"), None);
    }

    #[tokio::test]
    async fn antigravity_offers_no_thinking_levels_until_the_session_reports_them() {
        assert!(AgentHub::new()
            .effort_choices(AgentKind::Antigravity, None, None)
            .await
            .is_empty());
    }

    #[test]
    fn model_menu_has_no_hardcoded_official_cli_models() {
        let hub = AgentHub::new();
        for agent in [
            AgentKind::ClaudeCode,
            AgentKind::Codex,
            AgentKind::Antigravity,
            AgentKind::Opencode,
        ] {
            assert!(hub.menu_items(agent, None, "model").is_empty());
        }
    }

    #[tokio::test]
    async fn a_fast_first_reply_still_has_a_completed_turn_diff_when_the_baseline_arrives_late() {
        let repo = crate::remote::git::tests::init_temp_repo().await;
        let mut session = AgentSessionState::new(
            "codex:fast".into(),
            AgentKind::Codex,
            repo.path().to_string_lossy().into_owned(),
            String::new(),
        );
        let (root, tree) = checkpoint::capture_tree_baseline(repo.path())
            .await
            .unwrap()
            .unwrap();
        session.transcript.start_turn("instant".into());
        std::fs::write(repo.path().join("README.md"), "instant reply\n").unwrap();
        session.finish_turn(None);
        let baseline = checkpoint::commit_baseline(&root, &tree, &session.id, "first")
            .await
            .unwrap();
        let mut events = session.notify.subscribe();
        session.record_first_checkpoint(baseline);
        assert!(
            session.pending_checkpoint.is_none(),
            "a finished turn cannot leave its baseline for the next turn"
        );
        tokio::time::timeout(std::time::Duration::from_secs(3), async {
            while session.checkpoint_rev.load(Ordering::Relaxed) < 2 {
                events.changed().await.unwrap();
            }
        })
        .await
        .unwrap();
        let items = checkpoint::list(repo.path(), &session.id).await;
        assert_eq!(items.len(), 1);
        assert!(items[0].completed_ms.is_some());
        assert_eq!(items[0].files_changed, 1);
    }

    #[test]
    fn cancelled_turn_drops_its_pending_approvals_before_the_next_turn() {
        let mut session = AgentSessionState::new(
            "antigravity:x".into(),
            AgentKind::Antigravity,
            "/tmp".into(),
            String::new(),
        );
        session.transcript.start_turn("first".into());
        let (tx, mut rx) = mpsc::unbounded_channel();
        session.push_approval(
            AskedItem {
                id: "old".into(),
                kind: "command",
                subject: "test".into(),
                why: String::new(),
                questions: Vec::new(),
            },
            tx,
        );
        session.finish_turn(None);
        assert_eq!(session.state_label(), "idle");
        assert!(rx.is_closed());
        session.transcript.start_turn("second".into());
        assert!(!session.resolve_approval("old", Verdict::Approve));
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn agent_session_approval_resolves_pending_prompt_and_notifies() {
        let hub = AgentHub::new();
        let shared = hub.get_or_create_session(
            "codex:t1",
            AgentKind::Codex,
            "/tmp/repo".into(),
            "test".into(),
        );
        let (tx, mut rx) = mpsc::unbounded_channel();
        {
            let mut guard = shared.lock();
            guard.transcript.start_turn("turn-1".into());
            guard.transcript.push_text_delta("hello ");
            guard.transcript.push_text_delta("world");
            guard.transcript.upsert_tool(
                "cmd-1".into(),
                ToolView {
                    kind: "run",
                    title: "Run".into(),
                    command: "ls".into(),
                    ..ToolView::default()
                },
                Vec::new(),
                Some("loading"),
            );
            guard.push_approval(
                AskedItem {
                    id: "req-1".into(),
                    kind: "command",
                    subject: "rm -rf /tmp/x".into(),
                    why: "cleanup".into(),
                    questions: Vec::new(),
                },
                tx,
            );
            assert_eq!(guard.state_label(), "waiting");
        }

        assert!(hub.respond("codex:t1", "req-1", Verdict::Approve));
        assert!(matches!(rx.try_recv(), Ok(Verdict::Approve)));

        let guard = shared.lock();
        assert_eq!(guard.state_label(), "running");
        assert_eq!(guard.transcript.status()["asked"], json!([]));
        assert_eq!(guard.transcript.rows().len(), 2);
    }
}

#[test]
fn opencode_sessions_do_not_alias_antigravity_sessions() {
    let code = AgentKind::parse("opencode").unwrap();
    assert_ne!(code, AgentKind::Antigravity);
    assert_eq!(
        AgentKind::parse_session_id("opencode:same"),
        Some((code, "same"))
    );
}

#[test]
fn opencode_drafts_offer_build_and_plan_before_any_session_exists() {
    let modes = AgentHub::new().menu_items(AgentKind::Opencode, None, "mode");
    assert_eq!(
        modes.iter().map(|m| &m["id"]).collect::<Vec<_>>(),
        ["build", "plan"]
    );
}
