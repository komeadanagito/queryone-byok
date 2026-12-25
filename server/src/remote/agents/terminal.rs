//! Resolves live cmux terminals, buffers bounded terminal replay output, and redacts secrets before remote transmission.
use super::AgentKind;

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
fn surface(kind: AgentKind, id: &str, tree: &str) -> Option<String> {
    let agent = match kind {
        AgentKind::Codex => "codex",
        AgentKind::ClaudeCode => "claude",
        AgentKind::Antigravity => "antigravity",
    };
    let tag = format!(":tag:{agent}.{id}");
    let rows = tree.lines().filter_map(|line| {
        let mut columns = line.split('\t').skip(3);
        if columns.next()? != "process" {
            return None;
        }
        Some((columns.next()?.parse::<u32>().ok()?, columns.next()?))
    });
    let mut owners = rows.clone().filter(|(_, parent)| parent.ends_with(&tag));
    let (pid, _) = owners.next()?;
    if owners.next().is_some() {
        return None;
    }
    let mut targets = rows.filter(|(p, parent)| *p == pid && uuid::Uuid::parse_str(parent).is_ok());
    let (_, target) = targets.next()?;
    targets.next().is_none().then(|| target.to_owned())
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

pub(in crate::remote) async fn send(
    kind: AgentKind,
    id: &str,
    text: &str,
    images: &[std::sync::Arc<crate::remote::images::Image>],
) -> Result<bool> {
    tokio::time::timeout(Duration::from_secs(5), async {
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
            return Ok(false);
        };
        let Some(target) = surface(kind, id, &String::from_utf8_lossy(&top.stdout))
            .filter(|_| top.status.success())
        else {
            return Ok(false);
        };
        let mut prompt = text.to_owned();
        let lease = if images.is_empty() {
            None
        } else {
            let dir = tempfile::tempdir()
                .map_err(|_| Error::Provider("cmux image directory unavailable".into()))?;
            for (index, image) in images.iter().enumerate() {
                let path = attachment(dir.path(), index + 1, image.mime(), image.bytes())
                    .map_err(|_| Error::Provider("cmux image write failed".into()))?;
                prompt.push_str(&format!("\n[Image #{}] {}", index + 1, path.display()));
            }
            Some(dir)
        };
        // Hook delivery never types into a shell or overwrites an unfinished prompt.
        let mut child = Command::new(CMUX)
            .args([
                "agent", "message", &target, "--from", "QueryOne", "--json", "-",
            ])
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
        if let Some(dir) = lease {
            // The hook reads the paths asynchronously after cmux accepts the message.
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
        let target = "07E5160E-2539-4E43-9D0B-4F86758BFED0";
        let tree = format!(
            "0\t1\t1\tprocess\t42\tw:tag:codex.abc\tcodex\n0\t1\t1\tprocess\t42\t{target}\tcodex"
        );
        assert_eq!(
            surface(AgentKind::Codex, "abc", &tree).as_deref(),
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
