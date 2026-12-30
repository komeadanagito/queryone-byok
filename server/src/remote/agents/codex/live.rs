//! Follows complete Codex rollout records between authoritative thread snapshots.
use super::{apply_item, extract_user_message_text, restore_turns, Transcript};
use serde_json::{json, Value};
use std::{
    fs::File,
    io::{BufRead, BufReader, Read, Seek, SeekFrom},
    path::PathBuf,
    time::SystemTime,
};

#[derive(Clone, PartialEq)]
pub(super) struct Cursor {
    pub path: PathBuf,
    pub modified: SystemTime,
    pub offset: u64,
}

impl Cursor {
    pub fn read(&self) -> Option<(Self, Vec<Value>)> {
        let mut file = File::open(&self.path).ok()?;
        let meta = file.metadata().ok()?;
        if meta.len() <= self.offset {
            return None;
        }
        file.seek(SeekFrom::Start(self.offset)).ok()?;
        let mut reader = BufReader::new(file.take(meta.len() - self.offset));
        let mut next = self.clone();
        next.modified = meta.modified().ok()?;
        let mut events = Vec::new();
        let mut line = Vec::new();
        loop {
            line.clear();
            let len = reader.read_until(b'\n', &mut line).ok()?;
            // A partial JSON line belongs to the next tick.
            if !line.ends_with(b"\n") {
                break;
            }
            next.offset += len as u64;
            let mut record: Value = serde_json::from_slice(&line).ok()?;
            if record["type"] == "turn_context" {
                events.push(record);
                continue;
            }
            if record["type"] != "event_msg" {
                continue;
            }
            let event = record["payload"].take();
            match event["type"].as_str()? {
                "item_completed"
                    if !matches!(
                        event["item"]["type"].as_str(),
                        Some(
                            "UserMessage"
                                | "AgentMessage"
                                | "CommandExecution"
                                | "Reasoning"
                                | "ContextCompaction"
                        )
                    ) =>
                {
                    return None
                }
                "item_completed" | "task_started" | "task_complete" | "turn_aborted"
                | "token_count" => events.push(event),
                "user_message" | "agent_message" | "thread_rolled_back" => return None,
                _ => (),
            }
        }
        Some((next, events))
    }
}

pub(super) fn apply(id: &str, transcript: &mut Transcript, events: Vec<Value>) {
    for mut event in events {
        match event["type"].as_str() {
            Some("task_started") => {
                transcript.start_turn(event["turn_id"].as_str().unwrap_or_default().to_owned())
            }
            Some("task_complete" | "turn_aborted") => transcript.finish_turn(None),
            Some("token_count") => {
                if let Some(used) = event.pointer("/info/last_token_usage") {
                    transcript.context.codex(
                        used,
                        event
                            .pointer("/info/model_context_window")
                            .and_then(Value::as_u64),
                    );
                }
            }
            Some("item_completed") => {
                let mut item = event["item"].take();
                match item["type"].as_str() {
                    Some("UserMessage") => {
                        item["type"] = json!("userMessage");
                        if let Some(blocks) = item["content"].as_array_mut() {
                            for block in blocks {
                                if block["type"] == "local_image" {
                                    block["type"] = json!("localImage")
                                }
                            }
                        }
                        restore_turns(id, transcript, &[json!({"items":[item]})]);
                    }
                    Some("AgentMessage") => {
                        transcript.complete_text(&extract_user_message_text(&item))
                    }
                    Some("CommandExecution") => {
                        item["type"] = json!("commandExecution");
                        // Rollouts store argv, whereas thread/read supplies a display string.
                        if let Some(argv) = item["command"].as_array() {
                            let command = argv
                                .iter()
                                .filter_map(Value::as_str)
                                .collect::<Vec<_>>()
                                .join(" ");
                            item["command"] = Value::String(command);
                        }
                        item["aggregatedOutput"] = item["aggregated_output"].take();
                        apply_item(transcript, &item, true);
                    }
                    _ => (),
                }
            }
            _ => (),
        }
    }
}
