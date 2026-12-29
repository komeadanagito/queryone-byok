//! Binds original terminals to their sessions and provides bounded, redacted output.
mod draft_images;
pub(super) mod sent_images;
mod tmux;
use super::AgentKind;

#[derive(PartialEq)]
pub(in crate::remote) struct Target {
    pid: u32,
    pane: String,
    tmux: Option<std::path::PathBuf>,
}

use crate::{Error, Result};
use regex::Regex;
use serde::Serialize;
use std::{
    collections::{HashMap, VecDeque},
    process::Stdio,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

const CMUX: &str = "/Applications/cmux.app/Contents/Resources/bin/cmux";

/// Bounded per-session terminal replay buffer size (64 KiB).
pub(in crate::remote) const DEFAULT_BUFFER_CAPACITY: usize = 64 * 1024;
const MAX_TERMINAL_SESSIONS: usize = 128;
const REDACTED: &str = "[REDACTED]";

struct SecretPatterns {
    env_assignment: Regex,
    bearer: Regex,
    provider_tokens: Vec<Regex>,
}

fn secret_patterns() -> &'static SecretPatterns {
    static PATTERNS: OnceLock<SecretPatterns> = OnceLock::new();
    PATTERNS.get_or_init(|| SecretPatterns {
        // Mask env/config assignments first so quoted values with spaces or nested keys collapse cleanly.
        env_assignment: Regex::new(
            r#"(?i)\b([A-Za-z0-9_]*_(?:API_KEY|TOKEN|SECRET)\s*=\s*)(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s"'`;,&|\x1b]+)"#,
        )
        .expect("valid env secret regex"),
        bearer: Regex::new(r"(?i)\b(Bearer[ \t]+)([A-Za-z0-9._~+/=-]{6,})")
            .expect("valid bearer regex"),
        provider_tokens: vec![
            Regex::new(r"\bsk-[A-Za-z0-9_-]{8,}").expect("valid sk token regex"),
            Regex::new(r"\bgh[opusr]_[A-Za-z0-9_]{8,}").expect("valid github token regex"),
            Regex::new(r"\bAIza[0-9A-Za-z_-]{8,}").expect("valid google api key regex"),
            Regex::new(r"\bAKIA[0-9A-Z]{8,}").expect("valid aws access key regex"),
        ],
    })
}

/// Redacts common API keys, Bearer tokens, cloud credentials, and secret env assignments
/// before terminal output or replay buffers are sent to remote clients.
pub(in crate::remote) fn redact_secrets(input: &str) -> String {
    let patterns = secret_patterns();
    let mut out = patterns
        .env_assignment
        .replace_all(input, format!("${{1}}{REDACTED}"))
        .into_owned();
    out = patterns
        .bearer
        .replace_all(&out, format!("${{1}}{REDACTED}"))
        .into_owned();
    for regex in &patterns.provider_tokens {
        out = regex.replace_all(&out, REDACTED).into_owned();
    }
    out
}

/// Bounded ring buffer holding the most recent terminal output bytes for one session.
#[derive(Clone, Debug)]
pub(in crate::remote) struct TerminalBuffer {
    buf: VecDeque<u8>,
    capacity: usize,
    total_bytes: u64,
}

impl Default for TerminalBuffer {
    fn default() -> Self {
        Self::new(DEFAULT_BUFFER_CAPACITY)
    }
}

impl TerminalBuffer {
    pub(in crate::remote) fn new(capacity: usize) -> Self {
        Self {
            buf: VecDeque::with_capacity(capacity.min(DEFAULT_BUFFER_CAPACITY)),
            capacity,
            total_bytes: 0,
        }
    }

    pub(in crate::remote) fn push(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        self.total_bytes = self.total_bytes.saturating_add(chunk.len() as u64);
        if self.capacity == 0 {
            return;
        }
        if chunk.len() >= self.capacity {
            self.buf.clear();
            let start = chunk.len() - self.capacity;
            self.buf.extend(&chunk[start..]);
            return;
        }
        let overflow = (self.buf.len() + chunk.len()).saturating_sub(self.capacity);
        if overflow > 0 {
            self.buf.drain(..overflow);
        }
        self.buf.extend(chunk);
    }

    #[cfg(test)]
    pub(in crate::remote) fn push_str(&mut self, text: &str) {
        self.push(text.as_bytes());
    }

    #[cfg(test)]
    pub(in crate::remote) fn len(&self) -> usize {
        self.buf.len()
    }

    pub(in crate::remote) fn total_bytes(&self) -> u64 {
        self.total_bytes
    }

    pub(in crate::remote) fn truncated(&self) -> bool {
        self.total_bytes > self.buf.len() as u64
    }

    /// Replays buffered output as valid UTF-8 with secrets redacted.
    /// Skips orphaned leading UTF-8 continuation bytes left when wrap-around splits a code point.
    pub(in crate::remote) fn replay_redacted(&self) -> String {
        let bytes: Vec<u8> = self.buf.iter().copied().collect();
        let mut start = 0usize;
        while start < bytes.len() && (bytes[start] & 0b1100_0000) == 0b1000_0000 {
            start += 1;
        }
        let raw = String::from_utf8_lossy(&bytes[start..]);
        redact_secrets(&raw)
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(in crate::remote) struct TerminalReplay {
    pub output: String,
    pub total_bytes: u64,
    pub truncated: bool,
}

#[derive(Default)]
struct ReplayState {
    order: VecDeque<String>,
    sessions: HashMap<String, TerminalBuffer>,
}

/// Thread-safe per-session terminal output ring buffer store for remote client reconnection replay.
#[derive(Clone)]
pub(in crate::remote) struct TerminalReplayStore {
    capacity: usize,
    state: Arc<parking_lot::Mutex<ReplayState>>,
}

impl Default for TerminalReplayStore {
    fn default() -> Self {
        Self::new(DEFAULT_BUFFER_CAPACITY)
    }
}

impl TerminalReplayStore {
    pub(in crate::remote) fn new(capacity: usize) -> Self {
        Self {
            capacity,
            state: Arc::new(parking_lot::Mutex::new(ReplayState::default())),
        }
    }

    /// Appends raw terminal output for `session_id` and returns the redacted chunk ready to stream.
    pub(in crate::remote) fn record(&self, session_id: &str, chunk: &[u8]) -> String {
        let mut guard = self.state.lock();
        if !guard.sessions.contains_key(session_id) {
            while guard.sessions.len() >= MAX_TERMINAL_SESSIONS {
                if let Some(evicted) = guard.order.pop_front() {
                    guard.sessions.remove(&evicted);
                } else {
                    break;
                }
            }
            guard.order.push_back(session_id.to_owned());
        }
        let buffer = guard
            .sessions
            .entry(session_id.to_owned())
            .or_insert_with(|| TerminalBuffer::new(self.capacity));
        buffer.push(chunk);
        redact_secrets(&String::from_utf8_lossy(chunk))
    }

    /// Returns the redacted recent terminal output for a reconnecting remote client.
    pub(in crate::remote) fn replay(&self, session_id: &str) -> TerminalReplay {
        let guard = self.state.lock();
        match guard.sessions.get(session_id) {
            Some(buffer) => TerminalReplay {
                output: buffer.replay_redacted(),
                total_bytes: buffer.total_bytes(),
                truncated: buffer.truncated(),
            },
            None => TerminalReplay {
                output: String::new(),
                total_bytes: 0,
                truncated: false,
            },
        }
    }

    #[cfg(test)]
    pub(in crate::remote) fn remove(&self, session_id: &str) {
        let mut guard = self.state.lock();
        guard.sessions.remove(session_id);
        guard.order.retain(|id| id != session_id);
    }
}

// Saved hook records can outlive the terminal. Require the same live PID
// beneath both the exact session tag and a unique terminal surface.
fn surface(kind: AgentKind, id: &str, tree: &str) -> Option<(u32, String)> {
    let agent = match kind {
        AgentKind::Codex => "codex",
        AgentKind::ClaudeCode => "claude",
        AgentKind::Antigravity => "antigravity",
        AgentKind::Opencode => "opencode",
    };
    let tag = format!(":tag:{agent}.{id}");
    let rows = process_rows(tree);
    let mut owners = rows.clone().filter(|(_, parent)| parent.ends_with(&tag));
    let (pid, _) = owners.next()?;
    if owners.next().is_some() {
        return None;
    }
    unique_surface(pid, tree)
}

fn process_rows(tree: &str) -> impl Iterator<Item = (u32, &str)> + Clone {
    tree.lines().filter_map(|line| {
        let mut columns = line.split('\t').skip(3);
        if columns.next()? != "process" {
            return None;
        }
        Some((columns.next()?.parse::<u32>().ok()?, columns.next()?))
    })
}

fn rollout_pid(id: &str, files: &str, writer: Option<u32>) -> Option<u32> {
    uuid::Uuid::parse_str(id).ok()?;
    let mut pid = None;
    let mut found = None;
    for line in files.lines() {
        if let Some(value) = line.strip_prefix('p') {
            pid = value.parse::<u32>().ok();
            continue;
        }
        let Some(path) = line.strip_prefix('n') else {
            continue;
        };
        let Some(name) = path
            .rsplit('/')
            .next()?
            .strip_prefix("rollout-")
            .and_then(|s| s.strip_suffix(".jsonl"))
        else {
            continue;
        };
        if !path.contains("/sessions/") || !name.split('_').next()?.ends_with(&format!("-{id}")) {
            continue;
        }
        if writer.is_some() && writer != pid {
            continue;
        }
        if found.replace(pid?).is_some() {
            return None;
        }
    }
    found
}

fn writer_pid(id: &str, files: &str) -> Option<u32> {
    let expected = format!("/thread-writer-locks/{id}.lock");
    let mut current = None;
    let mut owner = None;
    let mut locks = Vec::new();
    for line in files.lines() {
        if let Some(value) = line.strip_prefix('p') {
            current = value.parse::<u32>().ok();
        }
        if line.starts_with('n')
            && line.contains("/thread-writer-locks/")
            && line.ends_with(".lock")
        {
            locks.push(current?);
            if line.ends_with(&expected) && owner.replace(current?).is_some() {
                return None;
            }
        }
    }
    let pid = owner?;
    if locks.iter().filter(|p| **p == pid).count() != 1 {
        return None;
    }
    rollout_pid(id, files, owner)
}

// cmux top sometimes omits all process rows under load. The terminal tree
// still maps the foreground writer's controlling tty to its surface.
fn tty_surface(tree: &serde_json::Value, tty: &str) -> Option<String> {
    if !tty.starts_with("tty") {
        return None;
    }
    let mut result = None;
    for window in tree["windows"].as_array()? {
        for workspace in window["workspaces"].as_array()? {
            for pane in workspace["panes"].as_array()? {
                for surface in pane["surfaces"].as_array()? {
                    if surface["type"] == "terminal" && surface["tty"] == tty {
                        let id = surface["id"].as_str()?;
                        uuid::Uuid::parse_str(id).ok()?;
                        if result.replace(id.to_owned()).is_some() {
                            return None;
                        }
                    }
                }
            }
        }
    }
    result
}

async fn codex_writer_target(id: &str) -> Option<(u32, String)> {
    let files = Command::new("/usr/sbin/lsof")
        .args(["-nP", "-a", "-c", "codex", "-Fpn"])
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    if !files.status.success() {
        return None;
    }
    let pid = writer_pid(id, &String::from_utf8_lossy(&files.stdout))?;
    let tree = Command::new(CMUX)
        .args(["--json", "--id-format", "uuids", "tree", "--all"])
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    if !tree.status.success() {
        return None;
    }
    let tree = serde_json::from_slice(&tree.stdout).ok()?;
    let ps = Command::new("/bin/ps")
        .args(["-p", &pid.to_string(), "-o", "tty=,pgid=,tpgid=,comm="])
        .kill_on_drop(true)
        .output()
        .await
        .ok()?;
    let line = std::str::from_utf8(&ps.stdout).ok()?.trim();
    let (tty, fields) = line.split_once(char::is_whitespace)?;
    if !ps.status.success() || !foreground(AgentKind::Codex, fields) {
        return None;
    }
    Some((pid, tty_surface(&tree, tty)?))
}

fn unique_surface(pid: u32, tree: &str) -> Option<(u32, String)> {
    let rows = process_rows(tree);
    let mut targets = rows.filter(|(p, parent)| *p == pid && uuid::Uuid::parse_str(parent).is_ok());
    let (_, target) = targets.next()?;
    targets.next().is_none().then(|| (pid, target.to_owned()))
}

fn attachment(
    dir: &std::path::Path,
    index: usize,
    mime: &str,
    bytes: &[u8],
) -> std::io::Result<std::path::PathBuf> {
    let ext = if mime == "image/png" { "png" } else { "jpg" };
    let path = dir.join(format!("image-{index}.{ext}"));
    std::fs::write(&path, bytes)?;
    Ok(path)
}

fn foreground(kind: AgentKind, line: &str) -> bool {
    let mut fields = line.split_whitespace();
    let Some(group) = fields
        .next()
        .and_then(|v| v.parse::<u32>().ok())
        .filter(|v| *v > 0)
    else {
        return false;
    };
    if fields.next().and_then(|v| v.parse().ok()) != Some(group) {
        return false;
    }
    let name = line.trim().rsplit(['/', ' ']).next().unwrap_or_default();
    match kind {
        AgentKind::ClaudeCode => matches!(name, "claude" | "claude.exe"),
        AgentKind::Codex => name == "codex",
        AgentKind::Antigravity => matches!(name, "antigravity" | "agy"),
        AgentKind::Opencode => name == "opencode",
    }
}

pub(in crate::remote) async fn resolve(kind: AgentKind, id: &str) -> Result<Option<Target>> {
    // Both pane resolvers require a Unix foreground process and tty.
    if cfg!(windows) {
        return Ok(None);
    }
    if let Some((pid, pane)) = cmux_target(kind, id).await? {
        return Ok(Some(Target {
            pid,
            pane,
            tmux: None,
        }));
    }
    if kind == AgentKind::Codex {
        return Ok(tmux::resolve(id).await.map(|(pid, pane, exe)| Target {
            pid,
            pane,
            tmux: Some(exe),
        }));
    }
    Ok(None)
}

async fn cmux_target(kind: AgentKind, id: &str) -> Result<Option<(u32, String)>> {
    if kind == AgentKind::Codex {
        if let Some(owner) = codex_writer_target(id).await {
            return Ok(Some(owner));
        }
    }
    let Ok(top) = Command::new(CMUX)
        .args([
            "--id-format",
            "uuids",
            "top",
            "--all",
            "--processes",
            "--format",
            "tsv",
        ])
        .kill_on_drop(true)
        .output()
        .await
    else {
        return Ok(None);
    };

    let tree = String::from_utf8_lossy(&top.stdout);
    let Some((pid, target)) = surface(kind, id, &tree) else {
        let tag = format!(":tag:{}.{}", kind.prefix().trim_end_matches(':'), id);
        if tree
            .lines()
            .any(|line| line.split('\t').nth(5).is_some_and(|p| p.ends_with(&tag)))
        {
            return Err(Error::Provider(
                "cmux no unique terminal for session".into(),
            ));
        }
        return Ok(None);
    };
    let ps = Command::new("/bin/ps")
        .args(["-p", &pid.to_string(), "-o", "pgid=,tpgid=,comm="])
        .kill_on_drop(true)
        .output()
        .await;
    if !top.status.success()
        || !ps.is_ok_and(|out| {
            out.status.success() && foreground(kind, &String::from_utf8_lossy(&out.stdout))
        })
    {
        return Err(Error::Provider("cmux agent is not in foreground".into()));
    }
    Ok(Some((pid, target)))
}

pub(in crate::remote) fn commands(
    kind: AgentKind,
    root: Option<&std::path::Path>,
    home: Option<&std::path::Path>,
) -> std::collections::BTreeSet<String> {
    use AgentKind::*;
    let builtins=match kind {
        Codex=>"status model presets ide permissions keymap vim experimental compact review diff mcp skills plan resume new fork init",
        ClaudeCode=>"help status model compact context cost review permissions mcp skills plan resume clear init",
        Antigravity=>"help model",
        Opencode=>"help models compact sessions new init undo redo",
    };
    let mut result = builtins
        .split_whitespace()
        .map(String::from)
        .collect::<std::collections::BTreeSet<_>>();
    let mut scan = |dir: std::path::PathBuf, skills: bool, prefix: &str| {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.take(512).flatten() {
            let path = entry.path();
            let name = if skills {
                if !path.join("SKILL.md").is_file() {
                    continue;
                }
                path.file_name()
            } else {
                if !path.is_file() || path.extension().is_none_or(|e| e != "md") {
                    continue;
                }
                path.file_stem()
            };
            if let Some(n) = name.and_then(|s| s.to_str()).filter(|s| {
                !s.is_empty()
                    && s.len() <= 100
                    && s.chars().all(|c| c.is_alphanumeric() || "-_.".contains(c))
            }) {
                result.insert(format!("{prefix}{n}"));
            }
        }
    };
    for base in home.into_iter().chain(root) {
        match kind {
            ClaudeCode => {
                scan(base.join(".claude/commands"), false, "");
                scan(base.join(".claude/skills"), true, "");
            }
            Codex => scan(base.join(".agents/skills"), true, "$"),
            Antigravity => scan(base.join(".agents/workflows"), false, ""),
            Opencode => scan(base.join(".opencode/commands"), false, ""),
        }
    }
    if let Some(home) = home {
        match kind {
            Codex => scan(
                std::env::var_os("CODEX_HOME")
                    .map(std::path::PathBuf::from)
                    .unwrap_or_else(|| home.join(".codex"))
                    .join("prompts"),
                false,
                "prompts:",
            ),
            Opencode => scan(home.join(".config/opencode/commands"), false, ""),
            _ => {}
        }
    }
    result
}

pub(in crate::remote) fn session_output(
    shared: &super::SharedSession,
    requested: &str,
) -> Option<String> {
    let session = shared.lock();
    if session.id != requested || session.agent != AgentKind::Codex || session.rewound() {
        return None;
    }
    let mut recent = Vec::new();
    let mut bytes = 0;
    for row in session.visible_rows().iter().rev() {
        let entry = match row.kind() {
            "human" if !row.text().is_empty() => format!("› {}", row.text()),
            "assistant" if !row.text().is_empty() => format!("• {}", row.text()),
            "tool" => {
                let Some(tool) = row.tool().filter(|tool| tool.kind == "run") else {
                    continue;
                };
                format!("$ {}\n{}", tool.command, tool.output)
            }
            _ => continue,
        };
        bytes += entry.len() + 2;
        recent.push(entry);
        if bytes >= DEFAULT_BUFFER_CAPACITY {
            break;
        }
    }
    drop(session);
    recent.reverse();
    let output = redact_secrets(recent.join("\n\n").trim_end());
    let start = output.len().saturating_sub(DEFAULT_BUFFER_CAPACITY);
    Some(output[output.ceil_char_boundary(start)..].to_owned())
}

fn screen_text(raw: &str) -> String {
    let lines = raw
        .lines()
        .map(str::trim_end)
        .collect::<Vec<_>>()
        .join("\n");
    redact_secrets(lines.trim_end())
}

pub(in crate::remote) async fn screen(
    kind: AgentKind,
    id: &str,
) -> Option<(String, Option<Vec<String>>)> {
    let (frame, target) = read_frame(kind, id).await?;
    let images = if kind == AgentKind::Codex {
        draft_images::previews(&frame, target.pid, id).await
    } else {
        None
    };
    Some((frame, images))
}

async fn read_frame(kind: AgentKind, id: &str) -> Option<(String, Target)> {
    let target = resolve(kind, id).await.ok()??;
    let mut cmd = Command::new(
        target
            .tmux
            .as_deref()
            .unwrap_or_else(|| std::path::Path::new(CMUX)),
    );
    if target.tmux.is_some() {
        cmd.args(["capture-pane", "-p", "-J", "-t", &target.pane]);
    } else {
        cmd.args(["read-screen", "--surface", &target.pane]);
    }
    let output = cmd.kill_on_drop(true).output().await.ok()?;
    // Discard the frame if the terminal was reused while reading.
    if !output.status.success()
        || output.stdout.len() > DEFAULT_BUFFER_CAPACITY * 4
        || resolve(kind, id).await.ok()?? != target
    {
        return None;
    }
    Some((
        screen_text(&String::from_utf8_lossy(&output.stdout)),
        target,
    ))
}

fn draft_suffix<'a>(frame: &str, original: &str, edited: &'a str) -> Option<&'a str> {
    let visible = visible_prompt(frame)?;
    if original.is_empty() || edited.contains("[REDACTED]") {
        return None;
    }
    let suffix = edited.strip_prefix(original)?;
    let current = visible.trim();
    if current == original {
        return Some(suffix);
    }
    // A previous paste may have finished after verification timed out.
    (current == edited
        || (original.ends_with(']')
            && original.contains("[Image #")
            && current.strip_prefix(original)?.strip_prefix(' ') == Some(suffix)))
    .then_some("")
}

fn visible_prompt(frame: &str) -> Option<String> {
    let start = frame
        .rmatch_indices("› ")
        .find(|(index, _)| {
            frame[..*index]
                .rsplit('\n')
                .next()
                .is_some_and(|line| line.trim().is_empty())
        })?
        .0;
    let prompt = frame[start..].strip_prefix("› ")?;
    let mut lines = prompt.lines();
    let mut visible = lines.next()?.to_owned();
    for line in lines {
        if line.starts_with("  ") && line.contains('·') {
            let model = line.trim_start().to_ascii_lowercase();
            if model.starts_with("gpt-")
                || model.starts_with("codex")
                || model.starts_with("o1")
                || model.starts_with("o3")
                || model.starts_with("o4")
            {
                return Some(visible);
            }
        }
        visible.push('\n');
        if !line.is_empty() {
            visible.push_str(line.strip_prefix("  ")?);
        }
    }
    None
}

fn confirmed_draft(frame: &str, base: &str, suffix: &str) -> bool {
    // Codex inserts a separator after an attachment, invisible in a trimmed screen.
    let matches = |expected: &str| draft_suffix(frame, expected, expected) == Some("");
    matches(&format!("{base}{suffix}"))
        || (base.ends_with(']')
            && base.contains("[Image #")
            && matches(&format!("{base} {suffix}")))
}

async fn terminal_key(target: &Target, key: &str) -> Result<bool> {
    let mut cmd = Command::new(
        target
            .tmux
            .as_deref()
            .unwrap_or_else(|| std::path::Path::new(CMUX)),
    );
    if target.tmux.is_some() {
        cmd.args([
            "send-keys",
            "-t",
            &target.pane,
            match key {
                "end" => "End",
                "escape" => "Escape",
                "enter" => "Enter",
                _ => return Err(Error::Provider(format!("unsupported terminal key: {key}"))),
            },
        ]);
    } else {
        cmd.args(["send-key", "--surface", &target.pane, key]);
    }
    let status = cmd.kill_on_drop(true).output().await;
    if status.is_ok_and(|out| out.status.success()) {
        Ok(true)
    } else {
        Err(Error::Provider("cmux did not confirm terminal key".into()))
    }
}

pub(in crate::remote) async fn interrupt_codex(
    id: &str,
    turn: &str,
    shared: &super::SharedSession,
) -> Result<()> {
    tokio::time::timeout(Duration::from_secs(5), async {
        let target = resolve(AgentKind::Codex, id).await?;
        // Resolving the terminal can outlast the task. Never send Escape to the next turn.
        {
            let session = shared.lock();
            if !session.external_codex_running() || session.transcript.running() != Some(turn) {
                return Err(Error::Cancelled);
            }
        }
        match target {
            Some(target) => terminal_key(&target, "escape").await.map(|_| ()),
            None => super::codex::interrupt::through_daemon(id, turn).await,
        }
    })
    .await
    .map_err(|_| Error::Provider("Codex terminal interrupt timed out".into()))?
}

pub(in crate::remote) async fn send(
    kind: AgentKind,
    id: &str,
    text: &str,
    images: &[std::sync::Arc<crate::remote::images::Image>],
    original: Option<&str>,
) -> Result<bool> {
    tokio::time::timeout(Duration::from_secs(5), async {
        let Some(target) = resolve(kind, id).await? else {
            return Ok(false);
        };
        let mut prompt = if let Some(original) = original {
            let changed =
                || Error::Provider("cmux terminal draft changed or no longer matches".into());
            if kind != AgentKind::Codex {
                return Err(changed());
            }
            let (frame, owner) = read_frame(kind, id).await.ok_or_else(changed)?;
            let suffix = draft_suffix(&frame, original, text).ok_or_else(changed)?;
            if owner != target {
                return Err(changed());
            }
            if suffix.is_empty() && images.is_empty() {
                return terminal_key(&target, "enter").await;
            }
            terminal_key(&target, "end").await?;
            suffix.to_owned()
        } else {
            text.to_owned()
        };
        let lease = if images.is_empty() {
            None
        } else {
            let dir = tempfile::tempdir()
                .map_err(|_| Error::Provider("cmux image directory unavailable".into()))?;
            for (index, image) in images.iter().enumerate() {
                let path = attachment(dir.path(), index + 1, image.mime(), image.bytes())
                    .map_err(|_| Error::Provider("cmux image write failed".into()))?;
                if kind == AgentKind::Codex {
                    sent_images::remember(id, &path, image.bytes());
                }
                prompt.push_str(&format!("\n[Image #{}] {}", index + 1, path.display()));
            }
            Some(dir)
        };
        // Keep cmux draft and approval guards enabled. Never retry a partial submission.
        let mut cmd = Command::new(
            target
                .tmux
                .as_deref()
                .unwrap_or_else(|| std::path::Path::new(CMUX)),
        );
        if target.tmux.is_some() {
            let unsafe_input = || Error::Provider("tmux prompt unavailable or occupied".into());
            if prompt.chars().any(|c| c.is_control() && c != '\n') {
                return Err(unsafe_input());
            }
            if original.is_none() {
                let (frame, owner) = read_frame(kind, id).await.ok_or_else(unsafe_input)?;
                if owner != target || !tmux::empty_prompt(&frame) {
                    return Err(unsafe_input());
                }
            }
            let buffer = format!("queryone-{}", uuid::Uuid::new_v4());
            cmd.args([
                "load-buffer",
                "-b",
                &buffer,
                "-",
                ";",
                "paste-buffer",
                "-p",
                "-d",
                "-b",
                &buffer,
                "-t",
                &target.pane,
            ]);
        } else {
            cmd.args(["paste", "--surface", &target.pane])
                .args(original.is_none().then_some("--submit"))
                .arg("-");
        }
        let mut child = cmd
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| Error::Provider("cmux message process failed to start".into()))?;
        let mut input = child
            .stdin
            .take()
            .ok_or_else(|| Error::Provider("cmux message input unavailable".into()))?;
        input
            .write_all(prompt.as_bytes())
            .await
            .map_err(|_| Error::Provider("cmux message input failed".into()))?;
        drop(input);
        if !child.wait().await.is_ok_and(|s| s.success()) {
            return Err(Error::Provider(
                "cmux did not confirm message delivery".into(),
            ));
        }
        if original.is_some() || target.tmux.is_some() {
            let base = original.unwrap_or_default();
            // A cursor move, paste guard or concurrent edit must not submit the wrong draft.

            // Poll only the screen. Never repeat a paste or Enter on a slow redraw.
            let mut confirmed = false;
            for delay in [80, 120, 200, 300] {
                tokio::time::sleep(Duration::from_millis(delay)).await;
                let Some((frame, owner)) = read_frame(kind, id).await else {
                    continue;
                };
                if owner != target {
                    break;
                }
                if confirmed_draft(&frame, base, &prompt) {
                    confirmed = true;
                    break;
                }
            }
            if !confirmed || resolve(kind, id).await?.as_ref() != Some(&target) {
                return Err(Error::Provider(
                    "cmux edited draft could not be verified".into(),
                ));
            }
            terminal_key(&target, "enter").await?;
        }
        if let Some(dir) = lease {
            // The agent reads the paths asynchronously after cmux accepts the message.
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3600)).await;
                drop(dir);
            });
        }
        Ok(true)
    })
    .await
    .map_err(|_| {
        Error::Provider("cmux message timed out; check the terminal before retrying".into())
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_messages_require_a_unique_live_process_for_the_exact_thread() {
        let target = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
        let tree = format!(
            "0\t1\t1\tprocess\t42\tw:tag:codex.abc\tcodex\n0\t1\t1\tprocess\t42\t{target}\tcodex"
        );
        assert_eq!(
            surface(AgentKind::Codex, "abc", &tree)
                .map(|(_, target)| target)
                .as_deref(),
            Some(target)
        );
        assert_eq!(surface(AgentKind::ClaudeCode, "abc", &tree), None);
        assert_eq!(surface(AgentKind::Codex, "ab", &tree), None);
        assert_eq!(
            surface(AgentKind::Codex, "abc", &tree.replace("42\tw", "43\tw")),
            None
        );
        assert_eq!(
            surface(
                AgentKind::Codex,
                "abc",
                &format!(
                    "{tree}\n0\t1\t1\tprocess\t42\t{}\tcodex",
                    uuid::Uuid::new_v4()
                )
            ),
            None
        );
    }

    #[test]
    fn secret_redactor_masks_tokens_keys_and_env_assignments_without_mangling_normal_text() {
        let sample = "\
export OPENAI_API_KEY=sk-proj-1234567890abcdef
export MY_SECRET=\"top secret value\"
AUTH_TOKEN='tok_987654321'
Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.sig
raw key sk-ant-api03-abcdef123456
gh oauth gho_1234567890abcdef and pat ghp_abcdef1234567890
google AIzaSyD1234567890abcdef and aws AKIAIOSFODNN7EXAMPLE
normal desk-lamp output and Bearer of good news
";
        let redacted = redact_secrets(sample);
        assert!(!redacted.contains("1234567890"));
        assert!(!redacted.contains("top secret value"));
        assert!(!redacted.contains("tok_987654321"));
        assert!(!redacted.contains("eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9"));
        assert!(!redacted.contains("sk-ant-api03"));
        assert!(!redacted.contains("gho_1234567890"));
        assert!(!redacted.contains("ghp_abcdef123456"));
        assert!(!redacted.contains("AIzaSyD"));
        assert!(!redacted.contains("AKIAIOSFODNN7EXAMPLE"));

        assert!(redacted.contains("export OPENAI_API_KEY=[REDACTED]"));
        assert!(redacted.contains("export MY_SECRET=[REDACTED]"));
        assert!(redacted.contains("AUTH_TOKEN=[REDACTED]"));
        assert!(redacted.contains("Authorization: Bearer [REDACTED]"));
        assert!(redacted.contains("normal desk-lamp output and Bearer of good news"));
    }

    #[test]
    fn ring_buffer_bounds_memory_handles_utf8_wrap_and_redacts_split_secrets_on_replay() {
        let mut buf = TerminalBuffer::new(32);
        buf.push_str("prefix-");
        buf.push_str("你好世界"); // 12 bytes
        assert!(!buf.truncated());
        buf.push_str("0123456789abcdef0123456789");
        assert!(buf.len() <= 32);
        assert!(buf.truncated());
        let replayed = buf.replay_redacted();
        assert!(!replayed.contains('\u{FFFD}'));
        assert!(replayed.ends_with("0123456789abcdef0123456789"));

        // Default capacity is 64 KiB and evicts oldest bytes once exceeded.
        let store = TerminalReplayStore::default();
        let big = "a".repeat(DEFAULT_BUFFER_CAPACITY + 100);
        store.record("term-1", big.as_bytes());
        // Split a secret across two chunks so replay catches it cleanly.
        store.record("term-1", b" key=sk-1234");
        store.record("term-1", b"567890abcdef\n");
        let replay = store.replay("term-1");
        assert!(replay.truncated);
        assert!(replay.output.len() <= DEFAULT_BUFFER_CAPACITY);
        assert!(!replay.output.contains("sk-1234567890abcdef"));
        assert!(replay.output.contains("[REDACTED]"));

        // Removing a session clears its buffer.
        store.remove("term-1");
        let cleared = store.replay("term-1");
        assert!(cleared.output.is_empty());
        assert_eq!(cleared.total_bytes, 0);
        assert!(!cleared.truncated);
    }
}

#[test]
fn terminal_attachment_is_readable_until_the_delivery_lease_ends() {
    let dir = tempfile::tempdir().unwrap();
    let path = attachment(dir.path(), 1, "image/png", b"picture").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"picture");
    drop(dir);
    assert!(!path.exists());
}

#[cfg(test)]
mod slash_tests {
    use super::*;
    #[test]
    fn slash_catalog_tracks_project_and_agent_without_leaking_across_sessions() {
        let root = tempfile::tempdir().unwrap();
        let dir = root.path().join(".claude/commands");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("review-x.md"), "private prompt").unwrap();
        let catalog = |kind| commands(kind, Some(root.path()), None);
        assert!(catalog(AgentKind::ClaudeCode).contains("review-x"));
        assert!(!catalog(AgentKind::Codex).contains("review-x"));
        assert!(catalog(AgentKind::Codex).contains("status"));
        std::fs::remove_dir_all(dir).unwrap();
        assert!(!catalog(AgentKind::ClaudeCode).contains("review-x"));
    }
    #[test]
    fn only_a_foreground_agent_can_receive_submitted_input() {
        assert!(foreground(AgentKind::Codex, "42 42 /bin/codex"));
        assert!(foreground(AgentKind::ClaudeCode, "42 42 /bin/claude.exe"));
        assert!(!foreground(AgentKind::Codex, "42 43 /bin/codex"));
        assert!(!foreground(AgentKind::Codex, "42 42 /bin/zsh"));
        assert!(!foreground(AgentKind::Codex, "-1 -1 /bin/codex"));
    }
}

#[test]
fn terminal_view_preserves_panel_layout_without_secrets_or_scrollback_padding() {
    let output = screen_text("  Session status    \n    API_TOKEN=private-value    \n\n");
    assert_eq!(output, "  Session status\n    API_TOKEN=[REDACTED]");
}

#[test]
fn continued_prompt_keeps_terminal_images_and_rejects_changed_drafts() {
    let frame = "› [Image #1] hello\n\n  GPT-6 · ~/repo";
    let original = "[Image #1] hello";
    assert_eq!(
        draft_suffix(frame, original, "[Image #1] hello world"),
        Some(" world")
    );
    assert_eq!(draft_suffix(frame, original, original), Some(""));
    assert_eq!(draft_suffix(frame, "hello", "hello world"), None);
    assert_eq!(draft_suffix(frame, original, "different"), None);
    assert_eq!(
        draft_suffix("› hello\n• done\n  GPT-6 · x", "hello", "hello world"),
        None
    );
}

#[test]
fn codex_keeps_a_space_after_an_image_only_draft() {
    assert!(confirmed_draft(
        "› [Image #1] 继续写\n  gpt-5.4 · ~/repo",
        "[Image #1]",
        "继续写"
    ));
    assert!(!confirmed_draft(
        "› [Image #2] 继续写\n  gpt-5.4 · ~/repo",
        "[Image #1]",
        "继续写"
    ));
}

#[test]
fn tmux_requires_one_foreground_owner_and_the_exact_rollout() {
    let id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    let files =
        format!("p42\nfn1\nn/home/test/.codex/sessions/2026/12/23/rollout-date-{id}_other.jsonl");
    let panes = "%1 /dev/ttys001\n%2 /dev/ttys002";
    let processes = "42 ttys001 42 42 /bin/codex";
    assert_eq!(
        tmux::owner(id, &files, panes, processes),
        Some((42, "%1".into()))
    );
    assert_eq!(tmux::owner("other", &files, panes, processes), None);
    assert_eq!(
        tmux::owner(id, &files, panes, "42 ttys001 42 50 /bin/codex"),
        None
    );
    assert_eq!(
        tmux::owner(id, &format!("{files}\n{files}"), panes, processes),
        None
    );
}

#[test]
fn preview_counts_only_attachments_in_the_current_prompt() {
    assert_eq!(draft_images::count("› [Image #1] [Image #2] hello\n  GPT-6.3-Astra low fast · ~/repo · [Image #1] title [Image #2]"),2);
    assert_eq!(
        draft_images::count("› [Image #1] old\n• reply\n› hello\n  gpt-5 · repo"),
        0
    );
    assert_eq!(
        draft_images::count("› [Image #1] [Image #2] hello\n  gpt-5 · repo"),
        2
    );
}

#[test]
fn verified_image_draft_can_be_submitted_again_without_appending_twice() {
    let frame = "› [Image #1] 帮我把这个放到前面\n  gpt-5 · repo";
    assert_eq!(
        draft_suffix(frame, "[Image #1]", "[Image #1] 帮我把这个放到前面"),
        Some("")
    );
    assert_eq!(draft_suffix(frame, "[Image #1]", "[Image #1] 另一条"), None);
    assert_eq!(
        draft_suffix(frame, "[Image #2]", "[Image #1] 帮我把这个放到前面"),
        None
    );
}

#[test]
fn untagged_codex_requires_one_writer_and_matching_rollout() {
    let id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
    let files = format!("p42\nn/home/.codex/thread-writer-locks/{id}.lock\nn/home/.codex/sessions/2026/rollout-date-{id}_other.jsonl");
    assert_eq!(writer_pid(id, &files), Some(42));
    let reader = format!("{files}\np43\nn/home/.codex/sessions/2026/rollout-date-{id}_other.jsonl");
    assert_eq!(writer_pid(id, &reader), Some(42));
    assert_eq!(
        writer_pid(
            id,
            &format!("{reader}\nn/home/.codex/thread-writer-locks/{id}.lock")
        ),
        None
    );
    assert_eq!(writer_pid(id, &files.replace("_other", "0_other")), None);
    assert_eq!(
        writer_pid(id, &files.replace("sessions", "elsewhere")),
        None
    );
    assert_eq!(
        writer_pid(
            id,
            &format!("{files}\nn/home/.codex/thread-writer-locks/other.lock")
        ),
        None
    );
    assert_eq!(
        writer_pid(id, &files.replace("lock\nn", "lock\np43\nn")),
        None
    );
}

#[test]
fn codex_matches_only_a_unique_terminal_even_when_process_stats_are_empty() {
    let id = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
    let terminal = serde_json::json!({"type":"terminal","id":id,"tty":"ttys001"});
    let tree = |surfaces: serde_json::Value| serde_json::json!({"windows":[{"workspaces":[{"panes":[{"surfaces":surfaces}]}]}]});
    assert_eq!(
        tty_surface(&tree(serde_json::json!([terminal])), "ttys001"),
        Some(id.to_owned())
    );
    assert_eq!(
        tty_surface(&tree(serde_json::json!([terminal, terminal])), "ttys001"),
        None
    );
    assert_eq!(
        tty_surface(&tree(serde_json::json!([terminal])), "ttys002"),
        None
    );
}

#[cfg(unix)]
#[tokio::test]
async fn stopping_codex_sends_escape_to_the_selected_pane_and_never_submits_a_draft() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let exe = dir.path().join("tmux");
    std::fs::write(&exe, "#!/bin/sh\n[ \"$*\" = 'send-keys -t %7 Escape' ]\n").unwrap();
    std::fs::set_permissions(&exe, std::fs::Permissions::from_mode(0o700)).unwrap();
    let target = Target {
        pid: 1,
        pane: "%7".into(),
        tmux: Some(exe),
    };
    assert!(terminal_key(&target, "escape").await.is_ok());
}
