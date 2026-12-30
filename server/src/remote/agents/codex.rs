//! Drives Codex via `codex app-server` JSON-RPC 2.0 over stdio.
#[cfg(test)]
mod cli_integration;
pub(super) mod interrupt;
mod live;
mod queue;
use std::{collections::HashMap, path::PathBuf, sync::Arc};

use parking_lot::Mutex;
use serde_json::{json, Value};
use tokio::sync::{mpsc, Mutex as AsyncMutex};
use tokio_util::sync::CancellationToken;

use crate::{Error, Result};

use super::{
    now_ms,
    process::{build_command, resolve_executable, JsonRpcIncoming, JsonRpcProcess, ManagedChild},
    AgentHub, AgentKind, AgentSessionSummary, Prompt, SharedSession,
};
use crate::remote::{
    models::Model,
    sessions::Verdict,
    transcript::{
        file_name, tail, AskedItem, AskedOption, AskedQuestion, Todo, ToolView, Transcript,
    },
};

#[derive(Default)]
struct Catalog {
    default: Option<String>,
    models: Vec<Model>,
}

// T3 CodexProvider.mapCodexModelCapabilities preserves the order reported by app-server.
fn listed_model(item: &Value) -> Option<Model> {
    let id = item["model"]
        .as_str()
        .or_else(|| item["id"].as_str())?
        .to_owned();
    let label = item["displayName"].as_str().unwrap_or(&id).to_owned();
    let mut model = Model::named(id.clone(), label, id);
    if let Some(efforts) = item["supportedReasoningEfforts"].as_array() {
        model.native_effort = true;
        for option in efforts {
            let Some(id) = option["reasoningEffort"]
                .as_str()
                .filter(|id| !id.is_empty())
            else {
                continue;
            };
            let label = match id {
                "none" => "None",
                "minimal" => "Minimal",
                "low" => "Low",
                "medium" => "Medium",
                "high" => "High",
                "xhigh" => "Extra High",
                "max" => "Max",
                "ultra" => "Ultra",
                "persistent" => "Persistent",
                other => other,
            };
            model.effort.choices.push((id.into(), label.into()));
        }
    }
    model.effort.usual = item["defaultReasoningEffort"]
        .as_str()
        .filter(|id| model.effort.has(id))
        .map(str::to_owned);
    Some(model)
}

#[derive(Clone, Default)]
pub(super) struct CodexDriver {
    state: Arc<CodexState>,
}

#[derive(Default)]
struct CodexState {
    catalog: Mutex<Catalog>,
    connect_lock: AsyncMutex<()>,
    shutdown: CancellationToken,
    client: Mutex<Option<CodexConnection>>,
    sessions: Mutex<HashMap<String, SharedSession>>,
    active_turns: Mutex<HashMap<String, String>>,
    observed: Mutex<HashMap<String, live::Cursor>>,
    resumed: Mutex<std::collections::HashSet<String>>,
}

#[derive(Clone)]
struct CodexConnection {
    rpc: JsonRpcProcess,
    child: Arc<AsyncMutex<Option<ManagedChild>>>,
}

impl CodexState {
    fn disconnected(&self) {
        *self.catalog.lock() = Catalog::default();
        self.resumed.lock().clear();
        self.active_turns.lock().clear();
        for shared in self.sessions.lock().values() {
            let mut session = shared.lock();
            if !session.observing_codex && session.transcript.running().is_some() {
                session.finish_turn(Some("Codex app-server disconnected during the turn".into()));
            }
        }
        *self.client.lock() = None;
    }
}

fn enabled_skills(result: &Value) -> Option<Vec<String>> {
    Some(
        result["data"]
            .as_array()?
            .iter()
            .flat_map(|entry| entry["skills"].as_array().into_iter().flatten())
            .filter(|skill| skill["enabled"] == true)
            .filter_map(|skill| skill["name"].as_str().map(str::to_owned))
            .collect(),
    )
}

fn tool_names(result: &Value) -> Option<Vec<String>> {
    let mut names = Vec::new();
    for server in result["data"].as_array()? {
        let name = server["name"].as_str()?;
        for tool in server["tools"].as_object()?.keys() {
            names.push(format!("{name} / {tool}"));
        }
    }
    Some(names)
}

// Discovery can wait on external MCP servers. Never delay opening a chat or sending a prompt.
fn discover_context(rpc: JsonRpcProcess, shared: &SharedSession) {
    let cwd = shared.lock().workspace.clone();
    let weak = Arc::downgrade(shared);
    tokio::spawn(async move {
        let skills = async {
            rpc.request("skills/list", json!({"cwds":[cwd]}))
                .await
                .ok()
                .and_then(|v| {
                    let names = enabled_skills(&v)?;
                    let bytes = v["data"]
                        .as_array()?
                        .iter()
                        .flat_map(|entry| entry["skills"].as_array().into_iter().flatten())
                        .filter(|item| item["enabled"] == true)
                        .map(|item| {
                            item["description"].as_str().unwrap_or_default().len()
                                + item["name"].as_str().unwrap_or_default().len()
                        })
                        .sum::<usize>();
                    Some((names, bytes.div_ceil(4)))
                })
        };
        let tools = async {
            let mut bytes = 0usize;
            let mut names = Vec::new();
            let mut cursor = Value::Null;
            loop {
                let response = rpc
                    .request(
                        "mcpServerStatus/list",
                        json!({"cursor":cursor,"detail":"toolsAndAuthOnly"}),
                    )
                    .await
                    .ok()?;
                names.extend(tool_names(&response)?);
                for server in response["data"].as_array()? {
                    bytes += serde_json::to_vec(&server["tools"]).ok()?.len();
                }
                cursor = response["nextCursor"].clone();
                if !cursor.is_string() {
                    return Some((names, bytes.div_ceil(4)));
                }
            }
        };
        let config = async {
            let response = rpc
                .request("config/read", json!({"cwd":cwd,"includeLayers":false}))
                .await
                .ok()?;
            let config = response["config"].as_object()?;
            Some(
                config
                    .get("model_auto_compact_token_limit")
                    .and_then(Value::as_u64),
            )
        };
        let mut files = Vec::new();
        for name in ["AGENTS.override.md", "AGENTS.md"] {
            if let Ok(meta) = tokio::fs::symlink_metadata(PathBuf::from(&cwd).join(name)).await {
                if meta.is_file() && meta.len() > 0 {
                    files.push((name.to_owned(), meta.len().div_ceil(4)));
                    break;
                }
            }
        }
        let (skills, mcp, threshold) = tokio::join!(skills, tools, config);
        if let Some(shared) = weak.upgrade() {
            let mut guard = shared.lock();
            let context = &mut guard.transcript.context;
            // Only sizes and names leave the host. Available schemas may be deferred.
            let catalog = context.catalog.get_or_insert_default();
            catalog.files = files;
            catalog.compact = threshold.flatten();
            catalog.automatic = threshold == Some(None);
            catalog.tools = mcp.as_ref().map(|(_, size)| *size);
            catalog.skills = skills.as_ref().map(|(_, size)| *size);
            context.skills = skills.map(|(names, _)| names);
            context.mcp = mcp.map(|(names, _)| names);
            guard.bump();
        }
    });
}

fn rollout_tail(path: &std::path::Path) -> Option<Vec<u8>> {
    use std::io::{Read, Seek, SeekFrom};
    let mut file = std::fs::File::open(path).ok()?;
    let size = file.metadata().ok()?.len().min(2 * 1024 * 1024);
    file.seek(SeekFrom::End(-(size as i64))).ok()?;
    let mut bytes = Vec::new();
    file.take(size).read_to_end(&mut bytes).ok()?;
    Some(bytes)
}

fn turn_settings(record: &Value) -> Option<(String, Option<String>)> {
    let payload = &record["payload"];
    let model = payload["model"].as_str().filter(|id| !id.is_empty())?;
    Some((
        model.to_owned(),
        payload["effort"].as_str().map(str::to_owned),
    ))
}

fn rollout_model(bytes: &[u8]) -> Option<(String, Option<String>)> {
    bytes.rsplit(|b| *b == b'\n').find_map(|line| {
        if !line[..line.len().min(160)]
            .windows(12)
            .any(|w| w == b"turn_context")
        {
            return None;
        }
        let record = serde_json::from_slice::<Value>(line).ok()?;
        if record["type"] != "turn_context" {
            return None;
        }
        turn_settings(&record)
    })
}

// A single pasted image can push the turn metadata out of the polling window.
// Only search older records on initial attachment, skipping large message bodies.
fn earlier_model(path: &std::path::Path) -> Option<(String, Option<String>)> {
    use std::io::{BufRead, BufReader, Read};
    let mut reader = BufReader::new(std::fs::File::open(path).ok()?);
    let mut model = None;
    let mut line = Vec::new();
    loop {
        line.clear();
        if reader
            .by_ref()
            .take(160)
            .read_until(b'\n', &mut line)
            .ok()?
            == 0
        {
            break;
        }
        let context = line.windows(12).any(|w| w == b"turn_context");
        if !line.ends_with(b"\n") && context {
            reader
                .by_ref()
                .take(1024 * 1024)
                .read_until(b'\n', &mut line)
                .ok()?;
        }
        if !line.ends_with(b"\n") {
            reader.skip_until(b'\n').ok()?;
        }
        if context {
            if let Some(id) = rollout_model(&line) {
                model = Some(id);
            }
        }
    }
    model
}

fn rollout_context(bytes: &[u8]) -> Option<(Value, Option<u64>)> {
    bytes.rsplit(|b| *b == b'\n').find_map(|line| {
        if !line.windows(11).any(|w| w == b"token_count") {
            return None;
        }
        let record = serde_json::from_slice::<Value>(line).ok()?;
        let event = &record["payload"];
        if record["type"] != "event_msg" || event["type"] != "token_count" {
            return None;
        }
        let info = &event["info"];
        info["last_token_usage"]["total_tokens"].as_u64()?;
        Some((
            info["last_token_usage"].clone(),
            info["model_context_window"].as_u64(),
        ))
    })
}

// A separate app-server reports unfinished external turns as interrupted.
// Only lifecycle events count; never infer activity from message text.
fn rollout_running(path: &std::path::Path) -> bool {
    use std::io::{BufRead, BufReader, Seek, SeekFrom};
    let Ok(mut file) = std::fs::File::open(path) else {
        return false;
    };
    if !file
        .metadata()
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.elapsed().ok())
        .is_some_and(|age| age.as_secs() < 600)
    {
        return false;
    }
    // Most recent lifecycle events fit in the tail even for multi-hour threads.
    // A long active turn can start before that window, so scan from the start on a miss.
    if file.metadata().is_ok_and(|meta| meta.len() > 262144) {
        if file.seek(SeekFrom::End(-262144)).is_ok() {
            let mut tail = BufReader::new(&mut file);
            if tail.skip_until(b'\n').is_ok() {
                if let Some(live) = last_activity(tail) {
                    return live;
                }
            }
        }
        if file.rewind().is_err() {
            return false;
        }
    }
    last_activity(BufReader::new(file)).unwrap_or(false)
}

fn last_activity(mut reader: impl std::io::BufRead) -> Option<bool> {
    use std::io::{BufRead, Read};
    let mut line = Vec::new();
    let mut live = None;
    loop {
        line.clear();
        match reader.by_ref().take(4096).read_until(b'\n', &mut line) {
            Ok(0) | Err(_) => break,
            _ => (),
        }
        if !line.ends_with(b"\n") {
            if reader.skip_until(b'\n').is_err() {
                break;
            }
            continue;
        }
        if !line.windows(5).any(|w| w == b"task_" || w == b"turn_") {
            continue;
        }
        let Ok(record) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if record["type"] != "event_msg" {
            continue;
        }
        match record["payload"]["type"].as_str() {
            Some("task_started") => live = Some(true),
            Some("task_complete" | "turn_aborted") => live = Some(false),
            _ => (),
        }
    }
    live
}

fn initialize_params() -> Value {
    json!({
        "clientInfo": {
            "name": "cursor-byok",
            "title": "Cursor BYOK",
            "version": env!("CARGO_PKG_VERSION"),
        },
        "capabilities": { "experimentalApi": true }
    })
}

impl CodexDriver {
    pub fn is_available(&self) -> bool {
        resolve_executable("codex").is_some()
    }

    pub async fn shutdown(&self) {
        self.state.shutdown.cancel();
        let _guard = self.state.connect_lock.lock().await;
        let conn = self.state.client.lock().take();
        if let Some(conn) = conn {
            if let Some(mut child) = conn.child.lock().await.take() {
                child.terminate().await;
            }
        }
    }

    async fn ensure_connected(&self) -> Result<JsonRpcProcess> {
        if self.state.shutdown.is_cancelled() {
            return Err(Error::Config("Agent workspace is shutting down".into()));
        }
        if let Some(conn) = self.state.client.lock().as_ref() {
            return Ok(conn.rpc.clone());
        }
        let _guard = self.state.connect_lock.lock().await;
        if self.state.shutdown.is_cancelled() {
            return Err(Error::Config("Agent workspace is shutting down".into()));
        }
        if let Some(conn) = self.state.client.lock().as_ref() {
            return Ok(conn.rpc.clone());
        }
        let exe = resolve_executable("codex")
            .ok_or_else(|| Error::Config("codex CLI is not installed on PATH".into()))?;
        let cmd = build_command(&exe, &["app-server"], None);
        let (rpc, mut incoming, mut child) = JsonRpcProcess::spawn(cmd, "codex")?;
        let init_result = tokio::select! {
            biased;
            () = self.state.shutdown.cancelled() => Err(Error::Config("Agent workspace is shutting down".into())),
            res = rpc.request("initialize", initialize_params()) => res,
        };
        if let Err(error) = init_result.and_then(|_| rpc.notify("initialized", json!({}))) {
            child.terminate().await;
            return Err(error);
        }

        let state = Arc::clone(&self.state);
        tokio::spawn(async move {
            while let Some(msg) = incoming.recv().await {
                match msg {
                    JsonRpcIncoming::Notification { method, params } => {
                        handle_notification(&state, &method, &params);
                    }
                    JsonRpcIncoming::Request { id, method, params } => {
                        handle_request(&state, id, &method, params);
                    }
                    JsonRpcIncoming::Closed => {
                        state.disconnected();
                        break;
                    }
                }
            }
        });

        *self.state.client.lock() = Some(CodexConnection {
            rpc: rpc.clone(),
            child: Arc::new(AsyncMutex::new(Some(child))),
        });
        Ok(rpc)
    }

    pub(super) fn catalog_model(&self, id: Option<&str>) -> Option<Model> {
        let catalog = self.state.catalog.lock();
        let id = id.or(catalog.default.as_deref())?;
        catalog.models.iter().find(|m| m.id == id).cloned()
    }

    pub(super) async fn load_catalog(&self) {
        if self.state.catalog.lock().models.is_empty() {
            // A CLI that cannot list models must still allow the conversation to open.
            let _ =
                tokio::time::timeout(std::time::Duration::from_secs(3), self.model_list()).await;
        }
    }

    pub async fn model_list(&self) -> Result<Vec<Model>> {
        let rpc = self.ensure_connected().await?;
        let mut params = json!({});
        let mut seen = std::collections::HashSet::new();
        let mut catalog = Catalog::default();
        loop {
            let result = rpc.request("model/list", params).await?;
            for item in result["data"].as_array().into_iter().flatten() {
                if let Some(model) = listed_model(item) {
                    if item["isDefault"] == true {
                        catalog.default = Some(model.id.clone());
                    }
                    catalog.models.push(model);
                }
            }
            let Some(cursor) = result["nextCursor"].as_str().filter(|c| !c.is_empty()) else {
                let choices = catalog.models.clone();
                *self.state.catalog.lock() = catalog;
                return Ok(choices);
            };
            if !seen.insert(cursor.to_owned()) {
                return Err(Error::Provider(
                    "Codex model/list repeated a pagination cursor".into(),
                ));
            }
            params = json!({"cursor":cursor});
        }
    }

    pub async fn list_sessions(&self) -> Vec<AgentSessionSummary> {
        let Ok(rpc) = self.ensure_connected().await else {
            return Vec::new();
        };
        let Ok(result) = rpc.request("thread/list", json!({ "limit": 40 })).await else {
            return Vec::new();
        };
        let items = result
            .get("data")
            .or_else(|| result.get("threads"))
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        // Codex lists the newest segment first and may repeat an id for older files.
        let mut seen = std::collections::HashSet::new();
        let mut items = items;
        items.retain(|item| {
            let Some(id) = item["id"].as_str() else {
                return false;
            };
            if !seen.insert(id.to_owned()) {
                return false;
            }
            if let Some(path) = item["path"].as_str() {
                let mut observed = self.state.observed.lock();
                if observed
                    .get(id)
                    .is_some_and(|cursor| cursor.path != std::path::Path::new(path))
                {
                    observed.remove(id);
                }
            }
            true
        });
        tokio::task::spawn_blocking(move || {
            items
                .into_iter()
                .filter_map(|item| {
                    let raw_id = item.get("id").and_then(Value::as_str)?.to_owned();
                    let workspace = item
                        .get("cwd")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_owned();
                    let title = item
                        .get("name")
                        .and_then(Value::as_str)
                        .filter(|name| !name.trim().is_empty())
                        .or_else(|| item["preview"].as_str())
                        .unwrap_or("")
                        .chars()
                        .take(80)
                        .collect::<String>();
                    let updated_ms = item
                        .get("updatedAt")
                        .and_then(Value::as_i64)
                        .map(|ts| if ts < 10_000_000_000 { ts * 1000 } else { ts })
                        .unwrap_or_else(now_ms);
                    Some(AgentSessionSummary {
                        id: AgentKind::Codex.format_session_id(&raw_id),
                        agent: AgentKind::Codex,
                        workspace,
                        title,
                        state: if item.pointer("/status/type").and_then(Value::as_str)
                            == Some("active")
                            || item["path"]
                                .as_str()
                                .is_some_and(|path| rollout_running(std::path::Path::new(path)))
                        {
                            "running"
                        } else {
                            "idle"
                        },
                        updated_ms,
                    })
                })
                .collect()
        })
        .await
        .unwrap_or_default()
    }

    pub async fn follow_history(&self) {
        loop {
            tokio::time::sleep(super::HISTORY_INTERVAL).await;
            let sessions = self.state.sessions.lock().clone();
            for (id, shared) in sessions {
                if shared.lock().notify.receiver_count() > 0 {
                    let _ = self.attach(&id, &shared).await;
                }
            }
        }
    }

    pub async fn attach(&self, raw_id: &str, shared: &SharedSession) -> Result<()> {
        if self.state.resumed.lock().contains(raw_id) || shared.lock().rewound() {
            return Ok(());
        }
        let last = self.state.observed.lock().get(raw_id).cloned();
        if let Some(cursor) = last.as_ref() {
            if let Ok(meta) = tokio::fs::metadata(&cursor.path).await {
                if meta.len() == cursor.offset && meta.modified().ok() == Some(cursor.modified) {
                    let guard = shared.lock();
                    if guard.open
                        && !(cursor
                            .modified
                            .elapsed()
                            .is_ok_and(|age| age.as_secs() >= 600)
                            && guard.transcript.running().is_some())
                    {
                        return Ok(());
                    }
                }
                if meta.len() > cursor.offset {
                    let previous = cursor.clone();
                    if let Ok(Some((next, events))) =
                        tokio::task::spawn_blocking(move || previous.read()).await
                    {
                        let mut guard = shared.lock();
                        if guard.observing_codex
                            && !guard.rewound()
                            && !self.state.resumed.lock().contains(raw_id)
                        {
                            let mut observed = self.state.observed.lock();
                            if observed.get(raw_id) != Some(cursor) {
                                return Ok(());
                            }
                            observed.insert(raw_id.into(), next);
                            drop(observed);
                            if !events.is_empty() {
                                for event in &events {
                                    if event["type"] == "turn_context" {
                                        if let Some((model, effort)) = turn_settings(event) {
                                            guard.model = Some(model);
                                            guard.observed_effort = effort;
                                        }
                                    }
                                    if let Some(client) = event["item"]["client_id"]
                                        .as_str()
                                        .filter(|_| event["item"]["type"] == "UserMessage")
                                    {
                                        guard.codex_queue.retain(|entry| entry["id"] != client);
                                    }
                                }
                                live::apply(raw_id, &mut guard.transcript, events);
                                guard.updated_ms = now_ms();
                                guard.bump();
                            }
                            return Ok(());
                        }
                    }
                }
            }
        }
        let rpc = self.ensure_connected().await?;
        let started = std::time::SystemTime::now();
        let mut res = rpc
            .begin_request(
                "thread/read",
                json!({"threadId":raw_id,"includeTurns":true}),
                std::time::Duration::from_secs(120),
            )?
            .await?;
        let thread = &mut res["thread"];
        let turns = thread["turns"]
            .as_array()
            .ok_or_else(|| Error::Provider("codex thread/read missing turns".into()))?;
        let has_queue = !shared.lock().codex_queue.is_empty();
        let confirmed = has_queue.then(|| queue::confirmed_inputs(turns));
        let last_turn = turns
            .last()
            .and_then(|turn| turn["id"].as_str())
            .unwrap_or_default()
            .to_owned();
        let mut live = thread["status"]["type"] == "active"
            || turns
                .last()
                .is_some_and(|turn| turn["status"] == "inProgress");
        let mut context = None;
        let mut observed_model = None;
        let mut snapshot = None;
        if let Some(path) = thread["path"].as_str().map(PathBuf::from) {
            if let Ok((time, offset)) = tokio::fs::metadata(&path)
                .await
                .and_then(|m| Ok((m.modified()?, m.len())))
            {
                let source = path.clone();
                let initial = !shared.lock().open;
                let (running, usage, model) = tokio::task::spawn_blocking(move || {
                    let tail = rollout_tail(&source).unwrap_or_default();
                    (
                        rollout_running(&source),
                        rollout_context(&tail),
                        rollout_model(&tail).or_else(|| {
                            if initial {
                                earlier_model(&source)
                            } else {
                                None
                            }
                        }),
                    )
                })
                .await
                .unwrap_or_default();
                live |= running;
                context = usage;
                observed_model = model;
                // A write racing the RPC must trigger another read on the next tick.
                if time < started {
                    snapshot = Some(live::Cursor {
                        path,
                        modified: time,
                        offset,
                    });
                }
            }
        }
        let mut transcript = restore_history(raw_id, thread["turns"].take()).await?;
        if let Some((used, limit)) = context {
            transcript.context.codex(&used, limit);
        }
        if live {
            transcript.start_turn(last_turn)
        }
        self.state
            .sessions
            .lock()
            .insert(raw_id.into(), shared.clone());
        let mut guard = shared.lock();
        if self.state.resumed.lock().contains(raw_id) || guard.rewound() {
            return Ok(());
        }
        {
            let mut observed = self.state.observed.lock();
            if observed.get(raw_id) != last.as_ref() {
                return Ok(());
            }
            if let Some(cursor) = snapshot {
                observed.insert(raw_id.into(), cursor);
            } else {
                observed.remove(raw_id);
            }
        }
        if let Some(cwd) = thread["cwd"].as_str().filter(|s| !s.is_empty()) {
            guard.workspace = cwd.into()
        }
        if let Some(ts) = thread["updatedAt"].as_i64() {
            guard.updated_ms = ts.saturating_mul(1000)
        }
        let discover = !guard.open;
        transcript.context.catalog = guard.transcript.context.catalog.take();
        transcript.context.skills = guard.transcript.context.skills.take();
        transcript.context.mcp = guard.transcript.context.mcp.take();
        guard.open = true;
        if let Some((model, effort)) = observed_model {
            guard.model = Some(model);
            guard.observed_effort = effort;
        }
        guard.observing_codex = true;
        if let Some(confirmed) = confirmed {
            guard.codex_queue.retain(|entry| {
                entry["id"]
                    .as_str()
                    .is_some_and(|id| !confirmed.contains(id))
            });
        }
        guard.transcript = transcript;
        guard.bump();
        drop(guard);
        if discover {
            let (driver, id, session) = (self.clone(), raw_id.to_owned(), shared.clone());
            tokio::spawn(async move { driver.refresh_queue(&id, &session).await });
            discover_context(rpc, shared);
        }
        Ok(())
    }

    async fn resume(&self, raw_id: &str, shared: &SharedSession) -> Result<()> {
        self.state
            .sessions
            .lock()
            .insert(raw_id.to_owned(), Arc::clone(shared));
        let rpc = self.ensure_connected().await?;
        if !self.state.resumed.lock().contains(raw_id) {
            let mut res = rpc.request("thread/resume", resume_params(raw_id)).await?;
            let history = if res.pointer("/thread/turns").is_some_and(Value::is_array) {
                Some(restore_history(raw_id, res["thread"]["turns"].take()).await?)
            } else {
                None
            };
            self.state.resumed.lock().insert(raw_id.to_owned());
            let mut guard = shared.lock();
            if let Some(cwd) = res
                .pointer("/thread/cwd")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
            {
                guard.workspace = cwd.to_owned();
            }
            if let Some(model) = res.get("model").and_then(Value::as_str) {
                guard.model = Some(model.to_owned());
            }
            if guard.effort.is_none() && guard.selected_model.is_none() {
                guard.effort = res
                    .get("reasoningEffort")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
            }
            guard.observing_codex = false;
            if let Some(mut transcript) = history {
                transcript.context = std::mem::take(&mut guard.transcript.context);
                guard.transcript = transcript;
            }
            guard.open = true;
            guard.bump();
        }
        Ok(())
    }

    pub async fn create_and_send(
        &self,
        hub: &AgentHub,
        workspace: &str,
        prompt: Prompt<'_>,
        model: Option<&str>,
        mode: Option<&str>,
        effort: Option<&str>,
    ) -> Result<SharedSession> {
        let rpc = self.ensure_connected().await?;
        let mut params = json!({
            "cwd": workspace,
            "approvalPolicy": approval_policy(mode),
            "sandbox": sandbox_mode(mode),
        });
        if let Some(model) = model {
            params["model"] = json!(model);
        }
        let res = rpc.request("thread/start", params).await?;
        let raw_id = res
            .pointer("/thread/id")
            .and_then(Value::as_str)
            .ok_or_else(|| Error::Provider("codex thread/start missing thread.id".into()))?
            .to_owned();
        self.state.resumed.lock().insert(raw_id.clone());

        let full_id = AgentKind::Codex.format_session_id(&raw_id);
        let title: String = prompt.text.chars().take(60).collect();
        let shared = hub.get_or_create_session(&full_id, AgentKind::Codex, workspace.into(), title);
        {
            let mut guard = shared.lock();
            guard.open = true;
            guard.model = model.map(ToOwned::to_owned).or_else(|| {
                res.get("model")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)
            });
            guard.mode = mode.map(ToOwned::to_owned);
            guard.effort = effort.map(ToOwned::to_owned);
        }
        self.state
            .sessions
            .lock()
            .insert(raw_id.clone(), Arc::clone(&shared));
        discover_context(rpc, &shared);
        self.send(hub, &raw_id, &shared, prompt, model, mode, effort)
            .await?;
        Ok(shared)
    }

    #[allow(clippy::too_many_arguments)]
    pub async fn send(
        &self,
        _hub: &AgentHub,
        raw_id: &str,
        shared: &SharedSession,
        prompt: Prompt<'_>,
        model: Option<&str>,
        mode: Option<&str>,
        effort: Option<&str>,
    ) -> Result<()> {
        let rpc = self.ensure_connected().await?;
        self.resume(raw_id, shared).await?;
        let params = turn_start_params(raw_id, prompt, model, mode, effort);
        {
            let mut guard = shared.lock();
            prompt.authorize()?;
            guard
                .transcript
                .said_with_uploads(prompt.text, prompt.images);
            guard.transcript.start_turn(String::new());
            guard.updated_ms = now_ms();
            if guard.title.is_empty() {
                guard.title = prompt.text.chars().take(60).collect();
            }
            guard.bump();
        }
        let res = match rpc.request("turn/start", params).await {
            Ok(res) => res,
            Err(error) => {
                shared.lock().finish_turn(Some(error.to_string()));
                return Err(error);
            }
        };
        // A very short turn can complete before the RPC response is scheduled.
        let mut guard = shared.lock();
        if guard.transcript.running() == Some("") {
            let Some(turn_id) = res.pointer("/turn/id").and_then(Value::as_str) else {
                guard.finish_turn(Some("Codex turn/start returned no turn id".into()));
                return Ok(());
            };
            self.state
                .active_turns
                .lock()
                .insert(raw_id.to_owned(), turn_id.to_owned());
            guard.transcript.start_turn(turn_id.to_owned());
            guard.bump();
        }
        Ok(())
    }

    pub async fn stop(&self, raw_id: &str) -> Result<()> {
        let rpc = self.ensure_connected().await?;
        let turn_id = self
            .state
            .active_turns
            .lock()
            .get(raw_id)
            .cloned()
            .unwrap_or_default();
        if turn_id.is_empty() {
            return Ok(());
        }
        rpc.request(
            "turn/interrupt",
            json!({ "threadId": raw_id, "turnId": turn_id }),
        )
        .await?;
        Ok(())
    }
}

// Ported from T3 Code CodexAdapter.ts (7f1fc05d), codexLoadPermissions.
// Codex can restart an active goal before turn/start applies the selected policy.
// Opening history has no explicit authorization to write.
fn resume_params(raw_id: &str) -> Value {
    json!({"threadId":raw_id,"sandbox":"read-only","approvalPolicy":"on-request","approvalsReviewer":"user"})
}

// T3 Code buildCodexTurnStartParams and codexRuntimeModeTurnDefaults,
// with QueryOne's existing approval choices and mode IDs.
fn turn_start_params(
    raw_id: &str,
    prompt: Prompt<'_>,
    model: Option<&str>,
    mode: Option<&str>,
    effort: Option<&str>,
) -> Value {
    let mut params = json!({
        "threadId": raw_id,
        "input":prompt.content(AgentKind::Codex),
        "approvalsReviewer": "user",
        "sandboxPolicy": {"type": match mode {
            Some("plan") => "readOnly",
            Some("never") => "dangerFullAccess",
            _ => "workspaceWrite",
        }},
        "approvalPolicy": approval_policy(mode),
    });
    if let Some(model) = model {
        params["model"] = json!(model);
    }
    if let Some(effort) = effort {
        params["effort"] = json!(effort);
    }
    params
}

fn approval_policy(mode: Option<&str>) -> &'static str {
    match mode {
        Some("never") => "never",
        _ => "on-request",
    }
}

fn sandbox_mode(mode: Option<&str>) -> &'static str {
    match mode {
        Some("never") => "danger-full-access",
        Some("plan") => "read-only",
        _ => "workspace-write",
    }
}

fn handle_notification(state: &Arc<CodexState>, method: &str, params: &Value) {
    let thread_id = params
        .get("threadId")
        .or_else(|| params.pointer("/turn/threadId"))
        .and_then(Value::as_str)
        .unwrap_or_default();
    let Some(shared) = state.sessions.lock().get(thread_id).cloned() else {
        return;
    };
    let mut guard = shared.lock();
    match method {
        "thread/tokenUsage/updated" => {
            let usage = &params["tokenUsage"];
            guard
                .transcript
                .context
                .codex(&usage["last"], usage["modelContextWindow"].as_u64());
        }
        "turn/started" => {
            let turn_id = params
                .pointer("/turn/id")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            state
                .active_turns
                .lock()
                .insert(thread_id.to_owned(), turn_id.clone());
            guard.transcript.start_turn(turn_id);
            guard.updated_ms = now_ms();
        }
        "turn/completed" => {
            state.active_turns.lock().remove(thread_id);
            guard
                .transcript
                .work_duration(params["turn"]["durationMs"].as_u64(), 0);
            let error = params
                .pointer("/turn/error/message")
                .and_then(Value::as_str)
                .map(ToOwned::to_owned);
            match params.pointer("/turn/status").and_then(Value::as_str) {
                Some("interrupted" | "cancelled") => guard.cancel_turn(),
                Some("failed") if error.is_none() => {
                    guard.finish_turn(Some("Codex turn failed".into()))
                }
                _ => guard.finish_turn(error),
            }
        }
        "error" => {
            if params.get("willRetry").and_then(Value::as_bool) == Some(true) {
                return;
            }
            state.active_turns.lock().remove(thread_id);
            let message = params
                .pointer("/error/message")
                .or_else(|| params.get("error"))
                .or_else(|| params.get("message"))
                .and_then(Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("Codex turn failed")
                .to_owned();
            guard.finish_turn(Some(message));
            return;
        }
        "item/agentMessage/delta" => {
            if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                guard.transcript.push_text_delta(delta);
            }
        }
        "item/reasoning/summaryTextDelta" | "item/reasoning/textDelta" => {
            if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                guard.transcript.push_thinking_delta(delta);
            }
        }
        "item/commandExecution/outputDelta" => {
            if let (Some(item_id), Some(delta)) = (
                params.get("itemId").and_then(Value::as_str),
                params.get("delta").and_then(Value::as_str),
            ) {
                guard.transcript.append_tool_output(item_id, delta);
            }
        }
        "item/fileChange/outputDelta" => {
            if let (Some(item_id), Some(delta)) = (
                params.get("itemId").and_then(Value::as_str),
                params.get("delta").and_then(Value::as_str),
            ) {
                if guard.transcript.existing_tool_row(item_id).is_none() {
                    guard.transcript.upsert_tool(
                        item_id.to_owned(),
                        ToolView {
                            kind: "edit",
                            title: "Edit".into(),
                            ..ToolView::default()
                        },
                        Vec::new(),
                        Some("loading"),
                    );
                }
                guard.transcript.append_tool_output(item_id, delta);
            }
        }
        "item/plan/delta" => {
            if let Some(delta) = params.get("delta").and_then(Value::as_str) {
                let item_id = params
                    .get("itemId")
                    .and_then(Value::as_str)
                    .filter(|id| !id.is_empty())
                    .unwrap_or("codex-plan");
                if guard.transcript.existing_tool_row(item_id).is_none() {
                    guard.transcript.upsert_tool(
                        item_id.to_owned(),
                        ToolView {
                            kind: "tool",
                            title: "Plan".into(),
                            ..ToolView::default()
                        },
                        Vec::new(),
                        Some("loading"),
                    );
                }
                guard.transcript.append_tool_output(item_id, delta);
            }
        }
        "turn/plan/updated" => {
            let explanation = params
                .get("explanation")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let todos: Vec<Todo> = params
                .get("plan")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|entry| {
                            let text = entry
                                .get("step")
                                .or_else(|| entry.get("content"))
                                .and_then(Value::as_str)?
                                .to_owned();
                            let state = match entry.get("status").and_then(Value::as_str) {
                                Some("completed") => "completed",
                                Some("inProgress" | "in_progress" | "running") => "running",
                                Some("cancelled" | "canceled") => "cancelled",
                                _ => "pending",
                            };
                            Some(Todo { text, state })
                        })
                        .collect()
                })
                .unwrap_or_default();
            if !todos.is_empty() || !explanation.is_empty() {
                let plan_id = params
                    .get("turnId")
                    .and_then(Value::as_str)
                    .filter(|s| !s.is_empty())
                    .map(|id| format!("codex-plan:{id}"))
                    .unwrap_or_else(|| "codex-plan".into());
                guard.transcript.upsert_tool(
                    plan_id,
                    ToolView {
                        kind: "tool",
                        title: "Todos".into(),
                        detail: explanation,
                        ..ToolView::default()
                    },
                    todos,
                    None,
                );
            }
        }
        "item/started" | "item/completed" => {
            let done = method == "item/completed";
            if let Some(item) = params.get("item") {
                apply_item(&mut guard.transcript, item, done);
            }
        }
        _ => {}
    }
    guard.bump();
}

fn handle_request(state: &Arc<CodexState>, rpc_id: Value, method: &str, params: Value) {
    let thread_id = params
        .get("threadId")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let Some(shared) = state.sessions.lock().get(&thread_id).cloned() else {
        if let Some(conn) = state.client.lock().as_ref() {
            let _ = conn
                .rpc
                .respond_error(rpc_id, -32601, "session not attached");
        }
        return;
    };
    let req_id = format!(
        "codex-req-{}",
        rpc_id
            .as_u64()
            .map(|n| n.to_string())
            .unwrap_or_else(|| rpc_id.to_string())
    );

    let item = match method {
        "item/commandExecution/requestApproval" => {
            let command = params
                .get("command")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            let reason = params
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            AskedItem {
                id: req_id.clone(),
                kind: "command",
                subject: command,
                why: reason,
                questions: Vec::new(),
            }
        }
        "item/fileChange/requestApproval" => {
            let reason = params
                .get("reason")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            AskedItem {
                id: req_id.clone(),
                kind: "write",
                subject: params
                    .get("grantRoot")
                    .and_then(Value::as_str)
                    .unwrap_or("Workspace files")
                    .to_owned(),
                why: reason,
                questions: Vec::new(),
            }
        }
        "item/tool/requestUserInput" => {
            let questions = params
                .get("questions")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|q| {
                            let qid = q.get("id").and_then(Value::as_str)?.to_owned();
                            let text = q
                                .get("question")
                                .and_then(Value::as_str)
                                .unwrap_or_default()
                                .to_owned();
                            let options = q
                                .get("options")
                                .and_then(Value::as_array)
                                .map(|opts| {
                                    opts.iter()
                                        .filter_map(|opt| {
                                            let label = opt.get("label").and_then(Value::as_str)?;
                                            Some(AskedOption {
                                                id: label.to_owned(),
                                                label: label.to_owned(),
                                            })
                                        })
                                        .collect()
                                })
                                .unwrap_or_default();
                            Some(AskedQuestion {
                                id: qid,
                                text,
                                multiple: false,
                                options,
                            })
                        })
                        .collect()
                })
                .unwrap_or_default();
            AskedItem {
                id: req_id.clone(),
                kind: "questions",
                subject: String::new(),
                why: String::new(),
                questions,
            }
        }
        _ => {
            if let Some(conn) = state.client.lock().as_ref() {
                let _ = conn
                    .rpc
                    .respond_error(rpc_id, -32601, "unsupported request");
            }
            return;
        }
    };

    let (tx, mut rx) = mpsc::unbounded_channel::<Verdict>();
    shared.lock().push_approval(item, tx);

    let state = Arc::clone(state);
    let method = method.to_owned();
    tokio::spawn(async move {
        let verdict = rx.recv().await.unwrap_or(Verdict::Reject);
        let response = match method.as_str() {
            "item/tool/requestUserInput" => match verdict {
                Verdict::Answers(answers) => {
                    let mut map = serde_json::Map::new();
                    for ans in answers {
                        let mut vals = ans.options;
                        if !ans.text.trim().is_empty() {
                            vals.push(ans.text);
                        }
                        map.insert(ans.question, json!({ "answers": vals }));
                    }
                    json!({ "answers": map })
                }
                _ => json!({ "answers": {} }),
            },
            _ => {
                let decision = match verdict {
                    Verdict::Approve => "accept",
                    Verdict::Always => "acceptForSession",
                    Verdict::Reject | Verdict::Answers(_) => "decline",
                };
                json!({ "decision": decision })
            }
        };
        if let Some(conn) = state.client.lock().as_ref() {
            let _ = conn.rpc.respond(rpc_id, response);
        }
    });
}

async fn restore_history(id: &str, turns: Value) -> Result<Transcript> {
    let id = id.to_owned();
    tokio::task::spawn_blocking(move || {
        let mut transcript = Transcript::default();
        if let Value::Array(items) = turns {
            restore_turns(&id, &mut transcript, &items);
        }
        transcript
    })
    .await
    .map_err(|e| Error::Provider(format!("Codex history reader failed: {e}")))
}

// Thread history is untrusted. Never follow arbitrary paths supplied by a client.
pub(super) fn clipboard_image(path: &str) -> Option<Vec<u8>> {
    use std::{io::Read, path::Path};
    let path = Path::new(path);
    let temp = std::env::temp_dir();
    let name = path.file_name()?.to_str()?;
    let token = name
        .strip_prefix("codex-clipboard-")
        .or_else(|| name.strip_prefix("clipboard-"))?
        .strip_suffix(".png")?;
    if token.is_empty()
        || !token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
        || (path.parent()? != temp && path.parent()? != temp.canonicalize().ok()?)
    {
        return None;
    }
    #[cfg(unix)]
    let file = {
        use rustix::fs::{open, Mode, OFlags};
        std::fs::File::from(
            open(
                path,
                OFlags::RDONLY | OFlags::NOFOLLOW | OFlags::NONBLOCK | OFlags::CLOEXEC,
                Mode::empty(),
            )
            .ok()?,
        )
    };
    #[cfg(not(unix))]
    let file = {
        if !path.symlink_metadata().ok()?.is_file() {
            return None;
        }
        std::fs::File::open(path).ok()?
    };
    let meta = file.metadata().ok()?;
    const LIMIT: u64 = 4 * 1024 * 1024;
    if !meta.is_file() || meta.len() > LIMIT {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
    (bytes.starts_with(b"\x89PNG\r\n\x1a\n") && bytes.len() <= LIMIT as usize).then_some(bytes)
}

fn restore_turns(id: &str, transcript: &mut Transcript, turns: &[Value]) {
    let mut skip_local = turns
        .iter()
        .flat_map(|t| t["items"].as_array().into_iter().flatten())
        .filter(|item| item["type"] == "userMessage")
        .flat_map(|item| item["content"].as_array().into_iter().flatten())
        .filter(|block| block["type"] == "localImage")
        .count()
        .saturating_sub(16);
    for turn in turns {
        if let Some(items) = turn.get("items").and_then(Value::as_array) {
            let start = transcript.rows().len();
            for item in items {
                let kind = item.get("type").and_then(Value::as_str).unwrap_or_default();
                if kind == "userMessage" {
                    let text = extract_user_message_text(item);
                    let (text, uploads) = super::terminal::sent_images::split(id, &text);
                    let images = item["content"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter(|p| matches!(p["type"].as_str(), Some("image" | "localImage")))
                        .count();
                    let images = images + uploads.len();
                    if !text.is_empty() || images > 0 {
                        transcript.said_with_images(text, images);
                        for bytes in uploads.into_iter().flatten() {
                            transcript.attach_image(&bytes);
                        }
                        for block in item["content"].as_array().into_iter().flatten() {
                            if block["type"] == "localImage" {
                                if skip_local > 0 {
                                    skip_local -= 1;
                                    continue;
                                }
                                if let Some(bytes) =
                                    block["path"].as_str().and_then(clipboard_image)
                                {
                                    transcript.attach_image(&bytes);
                                }
                            } else if block["type"] == "image" {
                                if let Some((header, data)) = block["url"]
                                    .as_str()
                                    .and_then(|url| url.split_once(";base64,"))
                                {
                                    if header.starts_with("data:image/") {
                                        transcript.attach_encoded_image(data);
                                    }
                                }
                            }
                        }
                    }
                } else {
                    apply_item(transcript, item, true);
                }
            }
            transcript.work_duration(turn["durationMs"].as_u64(), start);
        }
    }
}

fn extract_user_message_text(item: &Value) -> String {
    item.get("content")
        .and_then(Value::as_array)
        .map(|parts| {
            parts
                .iter()
                .filter_map(|p| p.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

fn apply_item(transcript: &mut Transcript, item: &Value, done: bool) {
    let kind = item.get("type").and_then(Value::as_str).unwrap_or_default();
    let id = item
        .get("id")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned();
    let status = if !done {
        Some("loading")
    } else if matches!(
        item["status"].as_str(),
        Some("failed" | "declined" | "rejected")
    ) {
        Some("error")
    } else {
        None
    };

    match kind {
        "agentMessage" => {
            if done {
                if let Some(text) = item.get("text").and_then(Value::as_str) {
                    transcript.complete_text(text);
                }
            } else {
                transcript.finish_streaming_reply();
            }
        }
        "reasoning" => {
            if done {
                transcript.finish_thinking(None);
            }
        }
        "commandExecution" => {
            let existing = transcript.existing_tool_row(&id).map(|(t, _)| t.clone());
            let command = item
                .get("command")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .or_else(|| existing.as_ref().map(|t| t.command.clone()))
                .unwrap_or_default();
            let output = item
                .get("aggregatedOutput")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(tail)
                .or_else(|| existing.as_ref().map(|t| t.output.clone()))
                .unwrap_or_default();
            let mut tool = existing.unwrap_or_else(|| ToolView {
                kind: "run",
                title: "Run".into(),
                ..ToolView::default()
            });
            tool.command = command;
            tool.output = output;
            if let Some([action]) = item["commandActions"].as_array().map(Vec::as_slice) {
                match action["type"].as_str() {
                    Some("read") => {
                        tool.title = "Read".into();
                        tool.path = action["path"].as_str().unwrap_or_default().into();
                    }
                    Some("search") => {
                        tool.title = "Search".into();
                        tool.detail = action["query"].as_str().unwrap_or_default().into();
                    }
                    Some("listFiles") => {
                        tool.title = "List".into();
                        tool.detail = action["path"].as_str().unwrap_or_default().into();
                    }
                    _ => {}
                }
            }
            transcript.upsert_tool(id, tool, Vec::new(), status);
        }
        "fileChange" => {
            let mut tool = transcript
                .existing_tool_row(&id)
                .map(|(t, _)| t.clone())
                .unwrap_or_else(|| ToolView {
                    kind: "edit",
                    title: "Edit".into(),
                    ..Default::default()
                });
            if let Some(files) = item["changes"].as_array().filter(|files| !files.is_empty()) {
                let previous = std::mem::take(&mut tool.changes);
                tool.omitted = 0;
                for file in files {
                    let Some(path) = file["kind"]["move_path"]
                        .as_str()
                        .or_else(|| file["path"].as_str())
                        .filter(|s| !s.is_empty())
                    else {
                        continue;
                    };
                    let diff = file["diff"].as_str().unwrap_or_default();
                    if diff.is_empty() {
                        if let Some(change) = previous.iter().find(|c| c.path == path) {
                            tool.repeat_preview(change);
                            continue;
                        }
                    }
                    match file["kind"]["type"].as_str() {
                        Some("add") if !diff.is_empty() => {
                            tool.compare(path, "", diff, false);
                        }
                        Some("delete") if !diff.is_empty() => {
                            tool.compare(path, diff, "", false);
                        }
                        _ => tool.patch(path, diff),
                    }
                }
                if let Some(first) = tool.changes.first() {
                    tool.path = first.path.clone();
                    tool.title = file_name(&tool.path);
                }
            }
            transcript.upsert_tool(id, tool, Vec::new(), status);
        }
        "plan" => {
            let existing = transcript.existing_tool_row(&id).map(|(t, _)| t.clone());
            let output = item
                .get("text")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(tail)
                .or_else(|| existing.map(|t| t.output))
                .unwrap_or_default();
            transcript.upsert_tool(
                id,
                ToolView {
                    kind: "tool",
                    title: "Plan".into(),
                    output,
                    ..ToolView::default()
                },
                Vec::new(),
                status,
            );
        }
        "mcpToolCall" => {
            let mut tool = transcript
                .existing_tool_row(&id)
                .map(|(tool, _)| tool.clone())
                .unwrap_or_else(|| ToolView {
                    kind: "mcp",
                    title: "MCP".into(),
                    ..Default::default()
                });
            if let Some(name) = item["tool"].as_str().filter(|s| !s.is_empty()) {
                tool.title = name.into();
            }
            if let Some(server) = item["server"].as_str().filter(|s| !s.is_empty()) {
                tool.detail = server.into();
            }
            transcript.upsert_tool(id, tool, Vec::new(), status);
        }
        "dynamicToolCall" | "collabAgentToolCall" | "imageView" | "imageGeneration" => {
            let name = item["tool"].as_str().unwrap_or_default();
            let mut tool = ToolView {
                kind: "tool",
                ..Default::default()
            };
            match kind {
                "collabAgentToolCall" => {
                    tool.title = "Subagent".into();
                    tool.detail = name.into();
                }
                "imageView" => {
                    tool.title = "view_image".into();
                    tool.path = item["path"].as_str().unwrap_or_default().into();
                }
                "imageGeneration" => tool.title = "GenerateImage".into(),
                _ => {
                    tool.title = name.into();
                    tool.identify_mcp();
                }
            }
            transcript.upsert_tool(id, tool, Vec::new(), status);
        }
        "webSearch" => {
            let query = item
                .get("query")
                .and_then(Value::as_str)
                .unwrap_or_default()
                .to_owned();
            transcript.upsert_tool(
                id,
                ToolView {
                    kind: "search",
                    title: "Search the web".into(),
                    detail: query,
                    ..ToolView::default()
                },
                Vec::new(),
                status,
            );
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn live_and_saved_usage_split_cached_and_reasoning_tokens_without_double_counting() {
        let saved = json!({"input_tokens":90,"cached_input_tokens":70,"output_tokens":10,"reasoning_output_tokens":3,"total_tokens":100});
        let live = json!({"inputTokens":90,"cachedInputTokens":70,"outputTokens":10,"reasoningOutputTokens":3,"totalTokens":100});
        let mut transcript = Transcript::default();
        for usage in [saved, live] {
            transcript.context.codex(&usage, Some(400));
            assert_eq!(
                transcript.status()["context"]["categories"],
                json!([
                    ["Cached input", 70],
                    ["New input", 20],
                    ["Output", 7],
                    ["Reasoning", 3]
                ])
            );
        }
        transcript
            .context
            .codex(&json!({"totalTokens":45}), Some(400));
        assert_eq!(transcript.status()["context"]["categories"], json!([]));
    }

    #[test]
    fn context_excludes_disabled_skills_and_tool_schemas() {
        let list = json!({"data":[{"skills":[{"name":"test","enabled":true},{"name":"disabled","enabled":false}]}]});
        assert_eq!(enabled_skills(&list), Some(vec!["test".to_owned()]));
        let tools = json!({"data":[{"name":"docs","tools":{"search":{"description":"private"}}}]});
        assert_eq!(tool_names(&tools), Some(vec!["docs / search".to_owned()]));
    }
    #[test]
    fn reopened_codex_chat_keeps_latest_model_after_large_image_events() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(
            file.path(),
            br#"{"type":"turn_context","payload":{"model":"old"}}
{"type":"turn_context","payload":{"model":"gpt-current","effort":"ultra"}}
{"type":"event_msg","payload":{"model":"other"}}"#,
        )
        .unwrap();
        file.as_file().set_len(5 * 1024 * 1024).unwrap();
        assert_eq!(
            rollout_model(&rollout_tail(file.path()).unwrap())
                .or_else(|| earlier_model(file.path())),
            Some(("gpt-current".into(), Some("ultra".into())))
        );
    }
    #[test]
    fn context_in_existing_chats_uses_last_window_not_lifetime_tokens() {
        let file = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(file.path(),br#"{"type":"event_msg","payload":{"type":"token_count","info":{"total_token_usage":{"total_tokens":999999},"last_token_usage":{"total_tokens":109400},"model_context_window":400000}}}
{"type":"event_msg","payload":{"type":"token_count","info":null}}"#).unwrap();
        assert_eq!(
            rollout_context(&rollout_tail(file.path()).unwrap()),
            Some((json!({"total_tokens":109400}), Some(400000)))
        );
    }
    use super::*;

    #[test]
    fn work_log_keeps_mcp_identity_and_each_files_patch_across_completion_and_replay() {
        let mcp = json!({"type":"mcpToolCall","id":"tool","server":"docs","tool":"lookup",
            "arguments":{"token":"private-input"}});
        let edit = json!({"type":"fileChange","id":"write","changes":[
            {"path":"src/a.ts","kind":{"type":"update"},"diff":"@@ -23 +23 @@\n-before\n+after\n"},
            {"path":"src/b.ts","kind":{"type":"add"},"diff":"first\nsecond\n"},
            {"path":"src/old.ts","kind":{"type":"delete"},"diff":"removed\n"}
        ]});
        let mut live = Transcript::default();
        apply_item(&mut live, &mcp, false);
        apply_item(&mut live, &mcp, true);
        apply_item(&mut live, &edit, false);
        apply_item(
            &mut live,
            &json!({"type":"fileChange","id":"write","changes":[]}),
            true,
        );
        let rows = serde_json::to_value(live.rows()).unwrap();
        assert_eq!(rows[0]["tool"]["kind"], "mcp");
        assert_eq!(rows[0]["tool"]["title"], "lookup");
        assert_eq!(rows[0]["tool"]["detail"], "docs");
        assert!(!rows.to_string().contains("private-input"));
        let changes = &rows[1]["tool"]["changes"];
        assert_eq!(changes[0]["diff"], "@@ -23 +23 @@\n-before\n+after\n");
        assert_eq!(changes[1]["path"], "src/b.ts");
        assert!(changes[1]["diff"]
            .as_str()
            .unwrap()
            .contains("+first\n+second"));
        assert!(changes[2]["diff"].as_str().unwrap().contains("-removed"));

        let mut saved = Transcript::default();
        restore_turns(
            "test",
            &mut saved,
            &[json!({"items":[mcp, edit],"durationMs":56600})],
        );
        let replay = serde_json::to_value(saved.rows()).unwrap();
        assert_eq!(replay[1]["tool"], rows[1]["tool"]);
        assert_eq!(replay[1]["workSeconds"], 57);
    }

    #[test]
    fn work_log_keeps_tool_identity_and_patch_when_a_completion_omits_payloads() {
        let mut log = Transcript::default();
        apply_item(
            &mut log,
            &json!({"type":"mcpToolCall","id":"a","tool":"search","server":"docs"}),
            false,
        );
        apply_item(
            &mut log,
            &json!({"type":"mcpToolCall","id":"a","status":"failed"}),
            true,
        );
        let lookup = log.rows()[0].tool().unwrap();
        assert_eq!(
            (lookup.title.as_str(), lookup.detail.as_str()),
            ("search", "docs")
        );
        assert_eq!(log.rows()[0].status(), Some("error"));
        let diff = "@@ -1 +1 @@\n-left\n+right\n";
        apply_item(
            &mut log,
            &json!({"type":"fileChange","id":"b","changes":[
                {"path":"a.txt","diff":diff},
                {"path":"b.txt","diff":"@@ -1 +1 @@\n-old\n+discard\n"}
            ]}),
            false,
        );
        apply_item(
            &mut log,
            &json!({"type":"fileChange","id":"b","changes":[
                {"path":"a.txt","diff":""},{"path":"c.txt","diff":"@@ -1 +1 @@\n-1\n+2\n"}
            ]}),
            true,
        );
        let changes = serde_json::to_value(&log.rows()[1].tool().unwrap().changes).unwrap();
        assert_eq!(changes[0]["diff"], diff);
        assert_eq!(changes[1]["path"], "c.txt");
        assert!(!changes.to_string().contains("discard"));
        apply_item(
            &mut log,
            &json!({"type":"fileChange","id":"c","changes":[{"path":"x.txt"}],"status":"declined"}),
            true,
        );
        assert_eq!(log.rows()[2].status(), Some("error"));
    }

    #[test]
    fn work_log_does_not_charge_a_tool_for_a_later_answer_only_continuation() {
        let mut log = Transcript::default();
        restore_turns(
            "test",
            &mut log,
            &[
                json!({"items":[{"type":"webSearch","id":"q","query":"docs"}],"durationMs":1000}),
                json!({"items":[{"type":"agentMessage","id":"reply","text":"Result"}],"durationMs":72000}),
            ],
        );
        let rows = serde_json::to_value(log.rows()).unwrap();
        assert_eq!(rows[0]["workSeconds"], 1);
    }

    #[test]
    fn work_log_labels_browser_image_and_subagent_actions_without_including_raw_inputs() {
        let mut log = Transcript::default();
        restore_turns(
            "test",
            &mut log,
            &[json!({"items":[
                {"type":"dynamicToolCall","id":"browser","tool":"browser_click","arguments":{"key":"private-input"}},
                {"type":"imageView","id":"v","path":"assets/icon.png"},
                {"type":"imageGeneration","id":"g","result":"private-input"},
                {"type":"collabAgentToolCall","id":"sub","tool":"spawnAgent","prompt":"private-input"}
            ]})],
        );
        let rows = serde_json::to_value(log.rows()).unwrap();
        assert_eq!(rows[0]["tool"]["title"], "browser_click");
        assert_eq!(rows[1]["tool"]["path"], "assets/icon.png");
        assert_eq!(rows[2]["tool"]["title"], "GenerateImage");
        assert_eq!(rows[3]["tool"]["title"], "Subagent");
        assert!(!rows.to_string().contains("private-input"));
    }

    #[test]
    fn work_log_uses_codex_action_metadata_without_losing_the_terminal_command() {
        let mut log = Transcript::default();
        apply_item(
            &mut log,
            &json!({"type":"commandExecution","id":"read","command":"cat a.ts",
            "commandActions":[{"type":"read","path":"src/a.ts","name":"a.ts"}]}),
            true,
        );
        let tool = log.rows()[0].tool().unwrap();
        assert_eq!(
            (
                tool.title.as_str(),
                tool.path.as_str(),
                tool.command.as_str()
            ),
            ("Read", "src/a.ts", "cat a.ts")
        );
        apply_item(
            &mut log,
            &json!({"type":"webSearch","id":"web","query":"docs"}),
            true,
        );
        assert_eq!(log.rows()[1].tool().unwrap().title, "Search the web");
    }

    #[test]
    fn work_log_limits_large_patches_without_splitting_unicode_or_losing_the_file_name() {
        let mut transcript = Transcript::default();
        apply_item(
            &mut transcript,
            &json!({"type":"fileChange","id":"big","changes":[
                {"path":"large.txt","kind":{"type":"update"},"diff":format!("@@ -1 +1 @@\n-old\n+{}", "你好".repeat(9000))}
            ]}),
            true,
        );
        let rows = serde_json::to_value(transcript.rows()).unwrap();
        let file = &rows[0]["tool"]["changes"][0];
        assert_eq!(file["path"], "large.txt");
        assert_eq!(file["truncated"], true);
        assert!(file["diff"].as_str().unwrap().len() <= 8192);
    }

    impl CodexDriver {
        fn fixture(&self, respond: impl FnMut(&str, &Value) -> Result<Value> + Send + 'static) {
            *self.state.client.lock() = Some(CodexConnection {
                rpc: JsonRpcProcess::fixture(respond),
                child: Arc::default(),
            });
        }
    }

    impl AgentHub {
        pub(in crate::remote) async fn observe_test_codex(
            &self,
            workspace: &str,
            respond: impl FnMut(&str, &Value) -> Result<Value> + Send + 'static,
        ) -> SharedSession {
            let shared = self.get_or_create_session(
                "codex:t",
                AgentKind::Codex,
                workspace.into(),
                "test thread".into(),
            );
            shared.lock().open = true;
            self.inner.codex.fixture(respond);
            self.inner.codex.attach("t", &shared).await.unwrap();
            shared
        }
    }

    #[test]
    fn terminal_screenshot_paths_are_replaced_by_attachment_counts() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("image-1.png");
        let mut transcript = Transcript::default();
        restore_turns(
            "test",
            &mut transcript,
            &[json!({"items":[{"type":"userMessage","content":[
                {"type":"text","text":format!("drag\n[Image #1] {}", path.display())}
            ]}]})],
        );
        let rows = serde_json::to_value(transcript.rows()).unwrap();
        assert_eq!(rows[0]["text"], "drag");
        assert_eq!(rows[0]["images"], 1);
        assert!(rows[0]["imageIds"].is_null());
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        super::super::terminal::sent_images::remember("test", &path, png.get_ref());
        let text = format!("[Image #1] {}", path.display());
        assert!(super::super::terminal::sent_images::split("other", &text).1[0].is_none());
        restore_turns(
            "test",
            &mut transcript,
            &[json!({"items":[{"type":"userMessage","content":[{"type":"text","text":text}]}]})],
        );
        let rows = serde_json::to_value(transcript.rows()).unwrap();
        assert_eq!(rows[1]["imageIds"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn clipboard_images_have_previews_without_opening_arbitrary_local_files() {
        let file = tempfile::Builder::new()
            .prefix("codex-clipboard-")
            .suffix(".png")
            .tempfile()
            .unwrap();
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(file.as_file(), image::ImageFormat::Png)
            .unwrap();
        let other = tempfile::NamedTempFile::new().unwrap();
        std::fs::copy(file.path(), other.path()).unwrap();
        let mut transcript = Transcript::default();
        restore_turns(
            "test",
            &mut transcript,
            &[json!({"items":[{"type":"userMessage","content":[
                {"type":"localImage","path":file.path()},
                {"type":"localImage","path":other.path()}
            ]}]})],
        );
        let rows = serde_json::to_value(transcript.rows()).unwrap();
        assert_eq!(rows[0]["images"], 2);
        assert_eq!(rows[0]["imageIds"].as_array().map(Vec::len), Some(1));
        assert!(!rows.to_string().contains("codex-clipboard"));
    }

    #[test]
    fn embedded_image_history_enables_previews_but_local_paths_are_never_exposed() {
        use base64::{engine::general_purpose::STANDARD, Engine};
        let mut png = std::io::Cursor::new(Vec::new());
        image::DynamicImage::new_rgb8(2, 2)
            .write_to(&mut png, image::ImageFormat::Png)
            .unwrap();
        let encoded = STANDARD.encode(png.into_inner());
        let mut transcript = Transcript::default();
        restore_turns(
            "test",
            &mut transcript,
            &[json!({"items":[{"type":"userMessage","content":[
                {"type":"image","url":format!("data:image/png;base64,{encoded}")},
                {"type":"localImage","path":"/private/photo.jpg"}
            ]}]})],
        );
        let rows = serde_json::to_value(transcript.rows()).unwrap();
        assert_eq!(rows[0]["images"], 2);
        assert_eq!(rows[0]["imageIds"].as_array().unwrap().len(), 1);
        assert!(!rows.to_string().contains(&encoded));
        assert!(!rows.to_string().contains("private"));
    }

    #[test]
    fn image_only_history_exposes_the_count_and_no_data_url() {
        let mut transcript = Transcript::default();
        restore_turns(
            "test",
            &mut transcript,
            &[
                json!({"items":[{"type":"userMessage","content":[{"type":"image","url":"data:image/png;base64,secret"}]}]}),
            ],
        );
        let rows = serde_json::to_value(transcript.rows()).unwrap();
        assert_eq!(rows[0]["images"], 1);
        assert!(!rows.to_string().contains("secret"));
    }

    #[test]
    fn resumed_turns_replace_the_previous_sandbox_even_after_full_access() {
        for (mode, sandbox) in [
            (Some("plan"), "readOnly"),
            (Some("on-request"), "workspaceWrite"),
            (None, "workspaceWrite"),
            (Some("never"), "dangerFullAccess"),
        ] {
            let turn = turn_start_params("t", Prompt::text("hello"), None, mode, None);
            assert_eq!(turn["sandboxPolicy"]["type"], sandbox);
            assert_eq!(turn["approvalsReviewer"], "user");
        }
    }

    #[test]
    fn opening_history_cannot_resume_an_active_goal_with_write_access() {
        assert_eq!(resume_params("t")["sandbox"], "read-only");
    }

    #[cfg(unix)]
    #[test]
    fn external_turn_stays_live_until_completion_or_abort() {
        use std::io::Write;
        let mut file = tempfile::NamedTempFile::new().unwrap();
        for (event, active) in [
            ("task_started", true),
            ("token_count", true),
            ("task_complete", false),
            ("task_started", true),
            ("turn_aborted", false),
        ] {
            writeln!(
                file,
                "{}",
                json!({"type":"event_msg","payload":{"type":event}})
            )
            .unwrap();
            assert_eq!(rollout_running(file.path()), active);
            writeln!(file, "{}", "x".repeat(300_000)).unwrap();
            assert_eq!(rollout_running(file.path()), active);
        }
    }

    #[test]
    fn a_live_rollout_supplies_the_exact_turn_to_interrupt_and_forgets_it_on_abort() {
        let mut transcript = Transcript::default();
        live::apply(
            "thread",
            &mut transcript,
            vec![json!({"type":"task_started","turn_id":"turn-a"})],
        );
        assert_eq!(transcript.running(), Some("turn-a"));
        live::apply(
            "thread",
            &mut transcript,
            vec![json!({"type":"turn_aborted","turn_id":"turn-a"})],
        );
        assert_eq!(transcript.running(), None);
        live::apply(
            "thread",
            &mut transcript,
            vec![json!({"type":"task_started","turn_id":"turn-b"})],
        );
        assert_eq!(transcript.running(), Some("turn-b"));
    }

    #[test]
    fn live_windows_commands_show_the_arguments_and_the_completed_output_together() {
        let event = json!({"type":"item_completed","item":{
            "type":"CommandExecution","id":"run","status":"completed",
            "command":["powershell.exe","-Command","echo Hello World"],
            "aggregated_output":"Hello World\r\n"
        }});
        let mut transcript = Transcript::default();
        live::apply("t", &mut transcript, vec![event]);
        let tool = transcript.rows()[0].tool().unwrap();
        assert!(
            tool.command.contains("echo Hello World"),
            "{}",
            tool.command
        );
        assert_eq!(tool.output.trim(), "Hello World");
    }

    #[tokio::test]
    async fn an_echo_retires_only_its_own_queue_entry_in_the_same_history_update() {
        use std::io::Write;
        let driver = CodexDriver::default();
        let hub = AgentHub::new();
        let shared =
            hub.get_or_create_session("codex:t", AgentKind::Codex, "/tmp".into(), String::new());
        let mut file = tempfile::NamedTempFile::new().unwrap();
        {
            let mut session = shared.lock();
            session.open = true;
            session.observing_codex = true;
            session.codex_queue = vec![
                json!({"id":"a","text":"same"}),
                json!({"id":"b","text":"same"}),
            ];
        }
        driver.state.observed.lock().insert(
            "t".into(),
            live::Cursor {
                path: file.path().into(),
                modified: std::time::SystemTime::UNIX_EPOCH,
                offset: 0,
            },
        );
        let echo = json!({"type":"event_msg","payload":{"type":"item_completed","item":{
            "type":"UserMessage","client_id":"a","content":[{"type":"text","text":"same"}]
        }}});
        writeln!(file, "{echo}").unwrap();
        driver.state.shutdown.cancel();
        driver.attach("t", &shared).await.unwrap();
        let snapshot = shared.lock().snapshot();
        assert_eq!(snapshot.rows.len(), 1);
        assert_eq!(
            snapshot.status["codexQueue"],
            json!([{"id":"b","text":"same"}])
        );
    }

    #[tokio::test]
    async fn reconnect_reconciles_native_receipts_with_history_without_exposing_image_data() {
        let driver = CodexDriver::default();
        let hub = AgentHub::new();
        let shared =
            hub.get_or_create_session("codex:t", AgentKind::Codex, "/tmp".into(), String::new());
        shared.lock().open = true;
        let mut listed = false;
        driver.fixture(move |method, _| match method {
            "thread/queue/list" if !listed => {
                listed = true;
                Ok(json!({"data":[
                    {"clientUserMessageId":"a","input":[{"type":"text","text":"same"}]},
                    {"clientUserMessageId":"b","input":[{"type":"text","text":"same"},{"type":"image","url":"data:image/png;base64,private"}]}
                ]}))
            }
            "thread/read" => Ok(json!({"thread":{"turns":[{"items":[
                {"type":"userMessage","clientId":"a","content":[{"type":"text","text":"same"}]}
            ]}]}})),
            "thread/queue/list" => Ok(json!({"data":[]})),
            _ => panic!("unexpected {method}"),
        });
        driver.refresh_queue("t", &shared).await;
        assert_eq!(shared.lock().codex_queue.len(), 2);
        driver.attach("t", &shared).await.unwrap();
        let snapshot = shared.lock().snapshot();
        assert_eq!(snapshot.rows[0].text(), "same");
        assert_eq!(
            snapshot.status["codexQueue"],
            json!([{"id":"b","text":"same","images":1}])
        );
        driver.refresh_queue("t", &shared).await;
        assert!(
            shared.lock().codex_queue.is_empty(),
            "the original client cancelled the remaining message"
        );
    }

    #[tokio::test]
    async fn losing_desktop_access_during_a_writer_conflict_prevents_native_queue_delivery() {
        let driver = CodexDriver::default();
        let hub = AgentHub::new();
        let shared =
            hub.get_or_create_session("codex:t", AgentKind::Codex, "/tmp".into(), String::new());
        shared.lock().observing_codex = true;
        let grant = CancellationToken::new();
        let cancel = grant.clone();
        driver.fixture(move |method, _| {
            assert_eq!(method, "thread/resume");
            cancel.cancel();
            Err(Error::Provider(
                "codex: thread t already has an active writer".into(),
            ))
        });
        let prompt = Prompt {
            grant: &grant,
            ..Prompt::text("not authorized")
        };
        let result = driver.queue_if_external("t", &shared, prompt).await;
        assert!(matches!(result, Err(Error::Config(_))));
        assert!(shared.lock().codex_queue.is_empty());
    }

    #[tokio::test]
    async fn terminal_appends_are_visible_once_without_rereading_the_thread() {
        use std::io::Write;
        let driver = CodexDriver::default();
        let mut file = tempfile::NamedTempFile::new().unwrap();
        let hub = AgentHub::new();
        let shared =
            hub.get_or_create_session("codex:t", AgentKind::Codex, "/tmp".into(), String::new());
        shared.lock().open = true;
        shared.lock().observing_codex = true;
        driver.state.observed.lock().insert(
            "t".into(),
            live::Cursor {
                path: file.path().to_owned(),
                modified: std::time::SystemTime::UNIX_EPOCH,
                offset: 0,
            },
        );
        let user = json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"UserMessage","content":[{"type":"text","text":"question"}]}}});
        let answer = json!({"type":"event_msg","payload":{"type":"item_completed","item":{"type":"AgentMessage","content":[{"type":"Text","text":"answer"}]}}});
        let context =
            json!({"type":"turn_context","payload":{"model":"live","effort":"persistent"}});
        write!(file, "{context}\n{user}\n{answer}").unwrap();
        driver.state.shutdown.cancel();
        driver.attach("t", &shared).await.unwrap();
        assert_eq!(shared.lock().transcript.rows().len(), 1);
        assert_eq!(
            shared.lock().snapshot().effort.as_deref(),
            Some("persistent")
        );
        assert_eq!(shared.lock().model.as_deref(), Some("live"));
        shared.lock().effort = Some("ultra".into());
        writeln!(file, "\n{context}").unwrap();
        driver.attach("t", &shared).await.unwrap();
        assert_eq!(shared.lock().snapshot().effort.as_deref(), Some("ultra"));
        driver.attach("t", &shared).await.unwrap();
        let guard = shared.lock();
        assert_eq!(
            guard
                .transcript
                .rows()
                .iter()
                .map(|r| r.text())
                .collect::<Vec<_>>(),
            vec!["question", "answer"]
        );
    }

    #[tokio::test]
    async fn rotated_history_follows_the_newest_file_even_when_the_previous_file_is_unchanged() {
        let driver = CodexDriver::default();
        driver.fixture(|method, _| {
            assert_eq!(method, "thread/list");
            Ok(json!({"data":[{"id":"t","path":"new","updatedAt":20},{"id":"t","path":"old","updatedAt":10}]}))
        });
        driver.state.observed.lock().insert(
            "t".into(),
            live::Cursor {
                path: "old".into(),
                modified: std::time::SystemTime::now(),
                offset: 0,
            },
        );
        let rows = driver.list_sessions().await;
        assert!(!driver.state.observed.lock().contains_key("t"));
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].updated_ms, 20000);
    }

    #[tokio::test]
    async fn external_writer_history_refreshes_without_claiming_the_thread() {
        let driver = CodexDriver::default();
        let mut n = 0;
        driver.fixture(move |method, _| {
            assert_eq!(method, "thread/read");
            n += 1;
            let status = if n == 1 { "inProgress" } else { "completed" };
            Ok(json!({"thread":{"turns":[{"status":status,"items":[{"type":"agentMessage","text":format!("reply{n}")}]}]}}))
        });
        let hub = AgentHub::new();
        let shared =
            hub.get_or_create_session("codex:t", AgentKind::Codex, "/tmp".into(), String::new());
        // The fixture implements only thread/read, not first-open MCP discovery.
        shared.lock().open = true;
        driver.attach("t", &shared).await.unwrap();
        assert_eq!(shared.lock().state_label(), "running");
        assert_eq!(shared.lock().snapshot().status["externalRunning"], true);
        let mut updates = shared.lock().notify.subscribe();
        tokio::select! {
            _ = driver.follow_history() => panic!("watcher stopped"),
            result = tokio::time::timeout(std::time::Duration::from_millis(900), async { while shared.lock().state_label() == "running" { updates.changed().await.unwrap(); } }) => {
                result.expect("external completion must appear within one second");
            }
        }
        let guard = shared.lock();
        assert_eq!(guard.state_label(), "idle");
        assert_eq!(guard.transcript.rows().len(), 1);
        assert_eq!(guard.transcript.rows()[0].text(), "reply2");
    }

    #[tokio::test]
    async fn losing_access_during_thread_resume_must_not_start_the_queued_turn() {
        let driver = CodexDriver::default();
        driver.fixture(|method, params| match method {
            "thread/resume" => Ok(json!({})),
            "turn/start" => {
                assert_eq!(params["input"][0]["text"], "desktop");
                Ok(json!({"turn":{"id":"local"}}))
            }
            _ => panic!("unexpected request {method}"),
        });
        let hub = AgentHub::new();
        let shared =
            hub.get_or_create_session("codex:t", AgentKind::Codex, "/tmp".into(), String::new());
        let grant = tokio_util::sync::CancellationToken::new();
        let prompt = Prompt {
            grant: &grant,
            ..Prompt::text("phone")
        };
        let (result, ()) = tokio::join!(biased;
            driver.send(&hub, "t", &shared, prompt, None, None, None),
            async { grant.cancel() }
        );
        assert!(result.is_err());
        assert!(shared.lock().transcript.rows().is_empty());
        driver
            .send(
                &hub,
                "t",
                &shared,
                Prompt::text("desktop"),
                None,
                None,
                None,
            )
            .await
            .unwrap();
        assert_eq!(shared.lock().transcript.running(), Some("local"));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn official_model_menu_includes_models_after_the_first_page() {
        let hub = AgentHub::new();
        let driver = &hub.inner.codex;
        let mut cmd = build_command(
            std::path::Path::new("/bin/sh"),
            &[
                "-ec",
                r#"
            read -r line
            echo '{"id":1,"result":{"data":[{"model":"one"}],"nextCursor":"next"}}'
            read -r line
            case "$line" in *model/list*'"cursor":"next"'*) ;; *) exit 1;; esac
            echo '{"id":2,"result":{"data":[{"model":"two","isDefault":true,"displayName":"Second","supportedReasoningEfforts":[{"reasoningEffort":"low"},{"reasoningEffort":"medium"},{"reasoningEffort":"high"},{"reasoningEffort":"xhigh"},{"reasoningEffort":"max"},{"reasoningEffort":"ultra"},{"reasoningEffort":"persistent"}],"defaultReasoningEffort":"low"}],"nextCursor":null}}'
        "#,
            ],
            None,
        );
        cmd.env_clear();
        let (rpc, _incoming, child) = JsonRpcProcess::spawn(cmd, "fixture").unwrap();
        *driver.state.client.lock() = Some(CodexConnection {
            rpc,
            child: Arc::new(AsyncMutex::new(Some(child))),
        });
        let models = driver.model_list().await.unwrap();
        assert_eq!(models.len(), 2);
        assert!(!models[0].native_effort);
        assert!(models[1].native_effort);
        assert_eq!(
            serde_json::to_value(&models[1]).unwrap(),
            json!({"id":"two","label":"Second","name":"two"})
        );
        assert_eq!(models[1].effort.usual.as_deref(), Some("low"));
        let shared =
            hub.get_or_create_session("codex:live", AgentKind::Codex, ".".into(), "live".into());
        shared.lock().model = Some("two".into());
        for session in [None, Some("codex:live")] {
            let items = hub.effort_choices_now(AgentKind::Codex, session, None);
            assert_eq!(
                items,
                hub.effort_choices(AgentKind::Codex, session, None).await
            );
            assert!(items.iter().map(|item| item["id"].as_str().unwrap()).eq([
                "low",
                "medium",
                "high",
                "xhigh",
                "max",
                "ultra",
                "persistent"
            ]));
        }
        shared.lock().model = Some("unknown".into());
        assert!(hub
            .effort_choices_now(AgentKind::Codex, Some("codex:live"), None)
            .is_empty());
    }

    #[tokio::test]
    async fn drafts_and_live_sessions_only_offer_declared_efforts() {
        let missing = listed_model(&json!({"model":"missing"})).unwrap();
        let limited = listed_model(&json!({
            "model":"limited",
            "supportedReasoningEfforts":[
                {"reasoningEffort":"minimal"},
                {"reasoningEffort":"xhigh"},
                {"reasoningEffort":"custom"}
            ],
            "defaultReasoningEffort":"xhigh"
        }))
        .unwrap();
        let without = listed_model(&json!({
            "model":"without",
            "supportedReasoningEfforts":[],
            "defaultReasoningEffort":"medium"
        }))
        .unwrap();
        let invalid = listed_model(&json!({
            "model":"invalid-default",
            "supportedReasoningEfforts":[{"reasoningEffort":"low"}],
            "defaultReasoningEffort":"high"
        }))
        .unwrap();
        assert_eq!(without.effort.usual, None);
        assert_eq!(invalid.effort.usual, None);
        let hub = AgentHub::new();
        for session in [None, Some("codex:active")] {
            let choices = hub
                .effort_choices(AgentKind::Codex, session, Some(&limited))
                .await;
            assert_eq!(
                choices,
                vec![
                    json!({"id":"minimal","label":"Minimal"}),
                    json!({"id":"xhigh","label":"Extra High"}),
                    json!({"id":"custom","label":"custom"})
                ]
            );
            assert!(hub
                .effort_choices(AgentKind::Codex, session, Some(&without))
                .await
                .is_empty());
            assert_eq!(
                hub.effort_choices(AgentKind::Codex, session, Some(&invalid))
                    .await,
                vec![json!({"id":"low","label":"Low"})]
            );
            assert!(hub
                .effort_choices(AgentKind::Codex, session, Some(&missing))
                .await
                .is_empty());
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn stop_targets_the_running_turn_and_clears_it_on_disconnect() {
        let driver = CodexDriver::default();
        let mut cmd = build_command(
            std::path::Path::new("/bin/sh"),
            &[
                "-ec",
                r#"
            read -r line
            case "$line" in *turn/interrupt*'"threadId":"t"'*'"turnId":"turn-2"'*) ;; *) exit 1;; esac
            echo '{"id":1,"result":{}}'
        "#,
            ],
            None,
        );
        cmd.env_clear();
        let (rpc, mut incoming, child) = JsonRpcProcess::spawn(cmd, "fixture").unwrap();
        *driver.state.client.lock() = Some(CodexConnection {
            rpc,
            child: Arc::new(AsyncMutex::new(Some(child))),
        });
        driver
            .state
            .active_turns
            .lock()
            .insert("t".into(), "turn-2".into());
        driver.stop("t").await.unwrap();
        assert!(matches!(
            incoming.recv().await,
            Some(JsonRpcIncoming::Closed)
        ));
        driver.state.disconnected();
        assert!(driver.state.active_turns.lock().is_empty());
        assert!(driver.state.client.lock().is_none());
    }

    #[test]
    fn interrupted_codex_turns_are_not_reported_as_completed_work() {
        let state = Arc::new(CodexState::default());
        let shared = AgentHub::new().get_or_create_session(
            "codex:t",
            AgentKind::Codex,
            String::new(),
            String::new(),
        );
        shared.lock().transcript.start_turn("turn".into());
        state.sessions.lock().insert("t".into(), shared.clone());
        handle_notification(
            &state,
            "turn/completed",
            &json!({
                "threadId":"t", "turn":{"id":"turn", "status":"interrupted"}
            }),
        );
        assert_eq!(shared.lock().state_label(), "idle");
        assert!(shared.lock().last_outcome.is_none());
    }

    #[test]
    fn disconnected_codex_does_not_leave_a_turn_spinning() {
        let state = CodexState::default();
        let shared = AgentHub::new().get_or_create_session(
            "codex:t",
            AgentKind::Codex,
            String::new(),
            String::new(),
        );
        shared.lock().transcript.start_turn("turn".into());
        state.sessions.lock().insert("t".into(), shared.clone());
        state.disconnected();
        let status = shared.lock().snapshot().status;
        assert_eq!(status["running"], false);
        assert!(status["error"].as_str().unwrap().contains("Codex"));
    }

    #[test]
    fn codex_error_notification_finishes_turn_unless_retrying() {
        let state = Arc::new(CodexState::default());
        let shared = AgentHub::new().get_or_create_session(
            "codex:err",
            AgentKind::Codex,
            String::new(),
            String::new(),
        );
        shared.lock().transcript.start_turn("t1".into());
        state.sessions.lock().insert("err".into(), shared.clone());
        state.active_turns.lock().insert("err".into(), "t1".into());

        handle_notification(
            &state,
            "error",
            &json!({"threadId": "err", "error": {"message": "temporary"}, "willRetry": true}),
        );
        assert_eq!(
            shared.lock().snapshot().status["running"],
            true,
            "retryable error must keep the turn running"
        );

        handle_notification(
            &state,
            "error",
            &json!({"threadId": "err", "error": {"message": "quota exceeded"}, "willRetry": false}),
        );
        let status = shared.lock().snapshot().status;
        assert_eq!(status["running"], false);
        assert_eq!(status["error"], "quota exceeded");
        assert!(!state.active_turns.lock().contains_key("err"));
    }

    #[test]
    fn codex_preserves_streamed_outputs_consecutive_messages_and_plan_deltas() {
        let state = Arc::new(CodexState::default());
        let shared = AgentHub::new().get_or_create_session(
            "codex:deltas",
            AgentKind::Codex,
            String::new(),
            String::new(),
        );
        state
            .sessions
            .lock()
            .insert("deltas".into(), shared.clone());

        // 1. Command outputDelta preserved when item/completed omits aggregatedOutput.
        handle_notification(
            &state,
            "item/started",
            &json!({"threadId":"deltas","item":{"id":"cmd-1","type":"commandExecution","command":"cargo test"}}),
        );
        handle_notification(
            &state,
            "item/commandExecution/outputDelta",
            &json!({"threadId":"deltas","itemId":"cmd-1","delta":"live stdout\n"}),
        );
        handle_notification(
            &state,
            "item/completed",
            &json!({"threadId":"deltas","item":{"id":"cmd-1","type":"commandExecution","command":"cargo test"}}),
        );

        // 2. Consecutive agentMessage completions are never dropped.
        handle_notification(
            &state,
            "item/completed",
            &json!({"threadId":"deltas","item":{"id":"m1","type":"agentMessage","text":"First"}}),
        );
        handle_notification(
            &state,
            "item/completed",
            &json!({"threadId":"deltas","item":{"id":"m2","type":"agentMessage","text":"Second"}}),
        );

        // 3. fileChange outputDelta streams into edit tool and survives completion.
        handle_notification(
            &state,
            "item/started",
            &json!({"threadId":"deltas","item":{"id":"fc-1","type":"fileChange","changes":[{"path":"src/main.rs"}]}}),
        );
        handle_notification(
            &state,
            "item/fileChange/outputDelta",
            &json!({"threadId":"deltas","itemId":"fc-1","delta":"+fn edited() {}\n"}),
        );
        handle_notification(
            &state,
            "item/completed",
            &json!({"threadId":"deltas","item":{"id":"fc-1","type":"fileChange","changes":[{"path":"src/main.rs"}]}}),
        );

        // 4. item/plan/delta and turn/plan/updated populate plan output and todos.
        handle_notification(
            &state,
            "item/plan/delta",
            &json!({"threadId":"deltas","itemId":"plan-1","delta":"1. Inspect\n2. Fix\n"}),
        );
        handle_notification(
            &state,
            "item/completed",
            &json!({"threadId":"deltas","item":{"id":"plan-1","type":"plan"}}),
        );
        handle_notification(
            &state,
            "turn/plan/updated",
            &json!({
                "threadId":"deltas",
                "turnId":"turn-1",
                "plan":[
                    {"step":"Inspect","status":"completed"},
                    {"step":"Fix","status":"inProgress"}
                ]
            }),
        );

        let rows = shared.lock().snapshot().rows;
        assert_eq!(rows.len(), 6);
        assert_eq!(rows[0].tool().unwrap().output, "live stdout\n");
        assert_eq!(rows[0].status(), None);
        assert_eq!(rows[1].text(), "First");
        assert_eq!(rows[2].text(), "Second");
        assert_eq!(rows[3].tool().unwrap().output, "+fn edited() {}\n");
        assert_eq!(rows[4].tool().unwrap().output, "1. Inspect\n2. Fix\n");
        assert_eq!(rows[4].status(), None);
        assert_eq!(rows[5].todos().len(), 2);
        assert_eq!(rows[5].todos()[0].state, "completed");
        assert_eq!(rows[5].todos()[1].state, "running");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn codex_send_bumps_notify_after_recording_turn_id() {
        let driver = CodexDriver::default();
        let script = r#"
            read -r line
            case "$line" in *thread/resume*) ;; *) exit 1;; esac
            echo '{"id":1,"result":{}}'
            read -r line
            case "$line" in *turn/start*) ;; *) exit 1;; esac
            sleep 0.15
            echo '{"id":2,"result":{"turn":{"id":"turn-real"}}}'
        "#;
        let mut cmd = build_command(std::path::Path::new("/bin/sh"), &["-ec", script], None);
        cmd.env_clear();
        let (rpc, _incoming, child) = JsonRpcProcess::spawn(cmd, "fixture").unwrap();
        *driver.state.client.lock() = Some(CodexConnection {
            rpc,
            child: Arc::new(AsyncMutex::new(Some(child))),
        });
        let hub = AgentHub::new();
        let shared =
            hub.get_or_create_session("codex:bump", AgentKind::Codex, "/tmp".into(), String::new());
        let mut notify = shared.lock().notify.subscribe();
        let send_fut = driver.send(&hub, "bump", &shared, Prompt::text("hi"), None, None, None);
        let observer = async {
            // Wait for the initial start_turn("") bump, then assert another bump arrives when turn-real lands.
            loop {
                notify.changed().await.unwrap();
                if shared.lock().transcript.running() == Some("") {
                    break;
                }
            }
            tokio::time::timeout(std::time::Duration::from_secs(2), notify.changed())
                .await
                .expect("recording turn_id from turn/start must bump subscribers")
                .unwrap();
            assert_eq!(shared.lock().transcript.running(), Some("turn-real"));
        };
        let (send_res, ()) = tokio::join!(send_fut, observer);
        send_res.unwrap();
    }
}
