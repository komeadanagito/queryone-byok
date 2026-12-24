//! Observes external Antigravity turns from the CLI's local transcript, without opening a writer.
use super::{AgentHub, AgentKind, Todo, Value};
use std::{
    collections::HashMap,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::Path,
    time::{Duration, SystemTime},
};

#[derive(Clone, Default, PartialEq)]
pub(in crate::remote::agents) struct Progress {
    pub running: bool,
    pub usage: Option<[u64; 3]>,
    pub todos: Vec<Todo>,
}

pub(super) fn steps(value: &Value) -> Vec<Todo> {
    let decoded;
    let items = if let Some(raw) = value.as_str() {
        decoded = serde_json::from_str::<Value>(raw).unwrap_or_default();
        &decoded
    } else {
        value
    };
    items
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|step| {
            let text = step["title"].as_str()?.trim();
            if text.is_empty() {
                return None;
            }
            let state = match step["status"].as_str() {
                Some("done" | "completed") => "completed",
                Some("in_progress" | "running") => "in_progress",
                Some("cancelled" | "canceled") => "cancelled",
                _ => "pending",
            };
            Some(Todo {
                text: text.to_owned(),
                state,
            })
        })
        .collect()
}

fn parse(bytes: &[u8]) -> Progress {
    let mut progress = Progress::default();
    let mut newest = true;
    for line in bytes.rsplit(|b| *b == b'\n') {
        let Ok(event) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let Some(kind) = event["type"].as_str() else {
            continue;
        };
        let calls = event["tool_calls"].as_array();
        if kind == "PLANNER_RESPONSE" && progress.usage.is_none() && event["input_tokens"].is_u64()
        {
            progress.usage = Some(
                ["cache_read_tokens", "input_tokens", "output_tokens"]
                    .map(|key| event[key].as_u64().unwrap_or_default()),
            );
        }
        if newest {
            newest = false;
            progress.running = match event["status"].as_str() {
                Some("CANCELED" | "CANCELLED" | "ERROR" | "FAILED") => false,
                Some("DONE") if kind == "PLANNER_RESPONSE" => calls.is_some_and(|c| !c.is_empty()),
                _ => true,
            };
        }
        if kind == "USER_INPUT" {
            break;
        }
        if let Some(call) = calls
            .into_iter()
            .flatten()
            .rev()
            .find(|c| c["name"] == "update_steps")
        {
            progress.todos = steps(&call["args"]["steps"]);
            break;
        }
    }
    progress
}

#[derive(Default)]
struct Turn {
    prompt: String,
    images: usize,
    replies: Vec<String>,
}

fn read_messages(mut reader: impl BufRead, turns: &mut Vec<Turn>) -> std::io::Result<u64> {
    let mut consumed = 0;
    let mut line = Vec::new();
    loop {
        line.clear();
        let len = reader.read_until(b'\n', &mut line)?;
        if len == 0 {
            break;
        }
        // Never skip a broken record and shift subsequent turn numbers.
        let Ok(event) = serde_json::from_slice::<Value>(&line) else {
            break;
        };
        let content = event["content"].as_str().unwrap_or_default();
        match event["type"].as_str() {
            Some("USER_INPUT") => {
                let Some((prompt, _)) = content
                    .trim_start()
                    .strip_prefix("<USER_REQUEST>")
                    .and_then(|s| s.split_once("</USER_REQUEST>"))
                else {
                    break;
                };
                let images = event["media"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter(|m| {
                        m["mime_type"]
                            .as_str()
                            .is_some_and(|s| s.starts_with("image/"))
                    })
                    .count();
                turns.push(Turn {
                    prompt: prompt.trim().into(),
                    images,
                    replies: vec![],
                });
            }
            Some("PLANNER_RESPONSE") if !content.trim().is_empty() => {
                if let Some(turn) = turns.last_mut() {
                    turn.replies.push(content.into());
                }
            }
            _ => {}
        }
        consumed += len as u64;
    }
    Ok(consumed)
}

fn sync_messages(chat: &mut super::Transcript, turns: &[Turn]) -> bool {
    let rows = chat.rows();
    let mut users = rows.iter().enumerate().filter(|(_, r)| r.kind() == "human");
    let Some((start, last)) = users.next_back() else {
        return false;
    };
    let index = users.count();
    let Some(current) = turns.get(index) else {
        return false;
    };
    // ACP may combine several planner responses in one row.
    if current.prompt != last.text().trim() {
        return false;
    }
    let before = rows.len();
    let existing = rows[start + 1..]
        .iter()
        .filter(|r| r.kind() == "assistant")
        .map(|r| r.text())
        .collect::<String>();
    let recovered = chat.recover_images(start, current.images);
    let mut offset = 0;
    for reply in &current.replies {
        if let Some(pos) = existing[offset..].find(reply.trim()) {
            offset += pos + reply.trim().len();
        } else if existing[offset..].trim().is_empty() {
            chat.wrote(reply);
        }
    }
    for turn in &turns[index + 1..] {
        chat.said_with_images(&turn.prompt, turn.images);
        for reply in &turn.replies {
            chat.wrote(reply);
        }
    }
    recovered || chat.rows().len() != before
}

#[derive(Default)]
struct Log {
    turns: Vec<Turn>,
    offset: u64,
    attached: bool,
    stamp: Option<(SystemTime, u64)>,
    progress: Progress,
}

impl Log {
    fn refresh(&mut self, path: &Path, attached: bool) -> std::io::Result<()> {
        let meta = path.metadata()?;
        let stamp = (meta.modified()?, meta.len());
        // A crashed CLI may never emit a terminal planner response.
        let recent = stamp.0.elapsed().unwrap_or_default() < Duration::from_secs(300);
        if (self.stamp != Some(stamp) || attached != self.attached) && (attached || recent) {
            let mut file = std::fs::File::open(path)?;
            if !attached || self.stamp.is_some_and(|(_, len)| len >= meta.len()) {
                self.turns.clear();
                self.offset = 0;
            }
            if attached {
                file.seek(SeekFrom::Start(self.offset))?;
                self.offset += read_messages(
                    BufReader::new((&mut file).take(meta.len() - self.offset)),
                    &mut self.turns,
                )?;
            }
            let size = meta.len().min(4 * 1024 * 1024);
            file.seek(SeekFrom::Start(meta.len() - size))?;
            let mut bytes = Vec::new();
            file.take(size).read_to_end(&mut bytes)?;
            self.progress = parse(&bytes);
            self.attached = attached;

            self.stamp = Some(stamp);
        }
        self.progress.running &= recent;
        Ok(())
    }
}

pub(in crate::remote::agents) async fn follow(hub: &AgentHub) {
    let Some(home) = dirs::home_dir() else { return };
    let root = home.join(".gemini/antigravity-cli/brain");
    let mut logs: HashMap<String, Log> = HashMap::new();
    loop {
        let mut ids: std::collections::HashSet<_> = hub
            .inner
            .discovered
            .lock()
            .get(&AgentKind::Antigravity)
            .into_iter()
            .flatten()
            .map(|s| s.id.clone())
            .collect();
        // A new thread may be open before it reaches the discovery list.
        ids.extend(hub.local_sessions().into_iter().filter_map(|shared| {
            let guard = shared.lock();
            (guard.agent == AgentKind::Antigravity && guard.notify.receiver_count() > 0)
                .then(|| guard.id.clone())
        }));
        let mut jobs = Vec::new();
        for id in ids {
            let Some((_, raw)) = AgentKind::parse_session_id(&id) else {
                continue;
            };
            let Ok(uuid) = uuid::Uuid::parse_str(raw) else {
                continue;
            };
            let attached = hub.get_session(&id).is_some();
            let path = root
                .join(uuid.to_string())
                .join(".system_generated/logs/transcript.jsonl");
            jobs.push((id, path, attached));
        }
        logs = tokio::task::spawn_blocking(move || {
            let mut next = HashMap::new();
            for (id, path, attached) in jobs {
                let mut log = logs.remove(&id).unwrap_or_default();
                if log.refresh(&path, attached).is_err() {
                    log = Log::default();
                }
                next.insert(id, log);
            }
            next
        })
        .await
        .unwrap_or_default();
        let mut running = std::collections::HashSet::new();
        for (id, log) in &logs {
            if log.progress.running {
                running.insert(id.clone());
            }
            if let Some(shared) = hub.get_session(id) {
                let mut guard = shared.lock();
                let changed = guard.open
                    && guard.restored.is_none()
                    && guard.transcript.running().is_none()
                    && sync_messages(&mut guard.transcript, &log.turns);
                if changed || guard.agy_progress != log.progress {
                    guard.agy_progress = log.progress.clone();
                    guard.bump();
                }
            }
        }
        {
            let mut previous = hub.inner.antigravity.state.running.lock();
            if *previous != running {
                *previous = running;
                hub.bump_overview();
            }
        }
        tokio::time::sleep(super::super::HISTORY_INTERVAL).await;
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn external_context_includes_cached_input_once() {
        let data=br#"{"type":"PLANNER_RESPONSE","input_tokens":30,"cache_read_tokens":200,"output_tokens":4}"#;
        let mut session = crate::remote::agents::AgentSessionState::new(
            "antigravity:test".into(),
            AgentKind::Antigravity,
            "/repo".into(),
            "demo".into(),
        );
        session.agy_progress = parse(data);
        assert_eq!(session.snapshot().status["context"]["used"], 234);
        session.agy_progress.running = false;
        session.transcript.context.measure(Some(240), Some(1000));
        let context = &session.snapshot().status["context"];
        assert_eq!(context["used"], 240);
        assert_eq!(
            context["categories"],
            serde_json::json!([
                ["Cached input", 200],
                ["New input", 30],
                ["Output", 4],
                ["Other", 6]
            ])
        );
    }
    #[test]
    fn replayed_prompt_recovers_missing_image_count_once() {
        let mut chat = super::super::Transcript::default();
        chat.said("see");
        chat.wrote("ok");
        let turns = [Turn {
            prompt: "see".into(),
            images: 4,
            replies: vec!["ok".into()],
        }];
        assert!(sync_messages(&mut chat, &turns));
        assert!(!sync_messages(&mut chat, &turns));
        assert_eq!(serde_json::to_value(&chat.rows()[0]).unwrap()["images"], 4);
    }
    #[test]
    fn external_messages_follow_an_open_chat_without_repeating_replayed_turns() {
        let mut chat = super::super::Transcript::default();
        chat.said("again");
        chat.wrote("first");
        let data = br#"{"type":"USER_INPUT","content":"<USER_REQUEST>again</USER_REQUEST>"}
{"type":"PLANNER_RESPONSE","content":"first"}
{"type":"USER_INPUT","content":"<USER_REQUEST>\nagain\n</USER_REQUEST>\n<ADDITIONAL_METADATA>private","media":[{"mime_type":"image/jpeg"}]}
{"type":"GENERIC","content":"private"}
{"type":"PLANNER_RESPONSE","thinking":"private","content":"last"}
"#;
        let mut turns = vec![];
        let offset = read_messages(&data[..data.len() - 5], &mut turns).unwrap();
        assert!(turns[1].replies.is_empty());
        assert!(sync_messages(&mut chat, &turns));
        read_messages(&data[offset as usize..], &mut turns).unwrap();
        assert!(sync_messages(&mut chat, &turns));
        assert!(!sync_messages(&mut chat, &turns));
        assert_eq!(
            chat.rows().iter().map(|r| r.text()).collect::<Vec<_>>(),
            ["again", "first", "again", "last"]
        );
        assert_eq!(serde_json::to_value(&chat.rows()[2]).unwrap()["images"], 1);
    }
    use super::*;
    #[test]
    fn external_steps_survive_completion_but_do_not_keep_the_spinner_alive() {
        let mut log = br#"{"type":"USER_INPUT"}
{"type":"PLANNER_RESPONSE","status":"DONE","tool_calls":[{"name":"update_steps","args":{"steps":"[{\"title\":\"Build\",\"status\":\"done\"},{\"title\":\"Test\",\"status\":\"in_progress\"}]"}}]}
{"type":"GENERIC","status":"DONE"}
"#.to_vec();
        let live = parse(&log);
        let mut session = crate::remote::agents::AgentSessionState::new(
            "antigravity:external".into(),
            AgentKind::Antigravity,
            "/repo".into(),
            "demo".into(),
        );
        session.transcript.used(
            super::super::ToolView::default(),
            vec![Todo {
                text: "old".into(),
                state: "pending",
            }],
            None,
        );
        session.agy_progress = live.clone();
        assert_eq!(session.state_label(), "running");
        let snapshot = session.snapshot();
        assert_eq!(snapshot.status["externalRunning"], true);
        assert_eq!(snapshot.rows.last().unwrap().todos().len(), 2);
        assert!(session.transcript.running().is_none());
        assert!(live.running);
        assert_eq!(live.todos[0].state, "completed");
        assert_eq!(live.todos[1].text, "Test");
        log.extend_from_slice(
            b"{\"type\":\"PLANNER_RESPONSE\",\"status\":\"DONE\",\"content\":\"ok\"}\n",
        );
        let ended = parse(&log);
        session.agy_progress = ended.clone();
        assert_eq!(session.state_label(), "idle");
        assert_eq!(session.snapshot().status["running"], false);
        assert!(!ended.running);
        assert_eq!(ended.todos, live.todos);
        log.extend_from_slice(b"{\"type\":\"USER_INPUT\"}\n{\"type\":");
        assert!(parse(&log).todos.is_empty());
        assert!(parse(&log).running);
        log.truncate(log.len() - 8);
        log.extend_from_slice(b"{\"type\":\"GENERIC\",\"status\":\"CANCELED\"}\n");
        assert!(!parse(&log).running);
    }
}
