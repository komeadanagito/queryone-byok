//! Owns native conversation selection, incremental transcripts and unacknowledged drafts.
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Default)]
pub struct Session {
    pub busy: bool,
    pub running: bool,
    pub request: Value,
    pub id: String,
    pub rows: Vec<Value>,
    pub projects: Vec<Value>,
    pub drafts: HashMap<String, String>,
    pub pending: Option<(String, String)>,
    pub status: String,
    pub ready: bool,
    pub awaiting: bool,
    pub online: bool,
    pub draft: Option<Value>,
}

impl Session {
    pub fn resume(&self, last: &str) -> Option<(String, String, String)> {
        self.projects
            .iter()
            .flat_map(|p| {
                p["chats"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(move |chat| {
                        let id = chat["id"].as_str()?;
                        let agent = chat["agent"].as_str().unwrap_or("cursor");
                        if !crate::AGENTS.iter().any(|(a, _)| *a == agent) {
                            return None;
                        }
                        Some((
                            (id == last, chat["updatedAt"].as_u64().unwrap_or_default()),
                            (
                                p["id"].as_str()?,
                                id,
                                chat["label"].as_str().unwrap_or("新对话"),
                            ),
                        ))
                    })
            })
            .max_by_key(|item| item.0)
            .map(|(_, (p, id, title))| (p.into(), id.into(), title.into()))
    }
    pub fn available(&self) -> bool {
        self.online && !self.busy && self.pending.is_none() && !self.awaiting
    }
    pub fn stop(&mut self) -> Option<Value> {
        if !self.available() || !self.running {
            return None;
        }
        self.busy = true;
        Some(json!({"command":{"type":"stop"}}))
    }
    pub fn can_answer(&self) -> bool {
        self.available()
            && self.request["id"].is_string()
            && matches!(
                self.request["kind"].as_str(),
                Some(
                    "command"
                        | "write"
                        | "delete"
                        | "web_search"
                        | "web_fetch"
                        | "plan"
                        | "mcp"
                        | "switch_mode"
                )
            )
    }
    pub fn answer(&mut self, approve: bool) -> Option<Value> {
        if !self.can_answer() {
            return None;
        }
        self.busy = true;
        Some(
            json!({"command":{"type":"answer","id":self.request["id"],"verdict":if approve{"approve"}else{"reject"}}}),
        )
    }

    pub fn select(&mut self, id: &str) -> Value {
        self.id = id.into();
        self.rows.clear();
        self.running = false;
        self.request = Value::Null;
        self.status.clear();
        self.draft = None;
        self.awaiting = false;
        self.ready = false;
        json!({"attach":id})
    }
    pub fn start(&mut self, path: &str, agent: &str) -> Value {
        self.select(&format!("draft:{agent}:{path}"));
        let draft = if agent == "cursor" {
            json!(path)
        } else {
            json!({"workspace":path,"agent":agent,"worktree":false,"branch":null})
        };
        self.draft = Some(draft.clone());
        json!({"draft":draft})
    }
    pub fn send(&mut self, text: &str) -> Option<Value> {
        if self.pending.is_some() || text.trim().is_empty() || self.id.is_empty() {
            return None;
        }
        self.drafts.insert(self.id.clone(), text.into());
        if !self.ready || !self.available() {
            return None;
        }
        self.pending = Some((self.id.clone(), text.into()));
        let mut cmd = json!({"type":"send","text":text});
        if self.draft.is_none() {
            cmd["session"] = json!(self.id);
        }
        Some(json!({"command":cmd}))
    }
    pub fn receive(&mut self, msg: Value) {
        match msg["type"].as_str().unwrap_or("") {
            "overview" => {
                self.online = true;
                self.projects = msg["workspaces"].as_array().cloned().unwrap_or_default();
            }
            "disconnect" => {
                self.pending = None;
                self.online = false;
                self.busy = false;
                self.running = false;
                self.request = Value::Null;
                self.ready = false;
                self.status = "连接中断，草稿已保留".into();
            }
            "done" => {
                self.busy = false;
                if let Some((key, text)) = self.pending.take() {
                    if self.drafts.get(&key) == Some(&text) {
                        self.drafts.remove(&key);
                    }
                    if self.draft.is_some() && key == self.id {
                        if let Some(id) = msg["session"].as_str() {
                            self.select(id);
                        } else {
                            self.awaiting = true;
                        }
                    }
                    self.status.clear();
                }
            }
            "refused" => {
                self.busy = false;
                self.pending = None;
                self.status = msg["message"]
                    .as_str()
                    .or(msg["code"].as_str())
                    .unwrap_or("发送失败")
                    .into();
            }
            "chat" => {
                if let Some(draft) = &self.draft {
                    let agent = draft["agent"].as_str().unwrap_or("cursor");
                    if msg["agent"].as_str().unwrap_or("cursor") != agent {
                        return;
                    }
                }
                if let Some(id) = msg["session"].as_str() {
                    if self.draft.is_some() && (self.pending.is_some() || self.awaiting) {
                        self.select(id);
                    }
                    if id != self.id {
                        return;
                    }
                } else if let Some(d) = &self.draft {
                    if msg["draft"].as_str() != d.as_str().or_else(|| d["workspace"].as_str()) {
                        return;
                    }
                } else {
                    return;
                }
                self.running = msg["running"] == true && msg["readOnly"] != true;
                self.request = if msg["readOnly"] == true {
                    Value::Null
                } else {
                    msg["asked"][0].clone()
                };
                self.ready = msg["readOnly"] != true && msg["canSendText"] != false;
                self.status = msg["error"]
                    .as_str()
                    .unwrap_or(if msg["running"] == true {
                        "正在处理…"
                    } else {
                        ""
                    })
                    .into();
                if let Some(rows) = msg["rows"].as_array() {
                    self.rows
                        .truncate(msg["from"].as_u64().unwrap_or(0) as usize);
                    self.rows.extend_from_slice(rows);
                }
            }
            _ => {}
        }
    }
}
#[cfg(test)]
#[path = "tests.rs"]
mod checks;
