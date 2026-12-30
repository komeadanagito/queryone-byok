//! Publishes the workspace and only the changed tail of a conversation to one connection.
use super::*;

impl Session<'_> {
    pub(super) async fn list(&mut self) -> Result<()> {
        let (mut message, cursor_reachable) = {
            let overview = self.overview.borrow_and_update();
            let mut message = overview.view();
            let reachable = message["reachable"].as_bool().unwrap_or(false);
            message["alerts"] = self
                .alerts
                .sample(&overview, &self.runtime.agents, reachable);
            message["phases"] = self.alerts.phases();
            message["quotas"] = json!(self.runtime.agents.quotas());
            (message, reachable)
        };
        message["discovering"] = json!(self.runtime.agents.discovering());
        let summaries = self.runtime.agents.summaries();
        let availability = self.runtime.agents.availability().await;
        let any_agent = availability.iter().any(|agent| agent.available) || !summaries.is_empty();

        let mut workspaces = message
            .get("workspaces")
            .and_then(Value::as_array)
            .cloned()
            .unwrap_or_default();

        // Tag existing Cursor chats with `agent: "cursor"`.
        for ws in &mut workspaces {
            if let Some(chats) = ws.get_mut("chats").and_then(Value::as_array_mut) {
                for chat in chats {
                    if let Some(obj) = chat.as_object_mut() {
                        obj.entry("agent").or_insert_with(|| json!("cursor"));
                    }
                }
            }
        }

        // Merge local agent sessions (Claude Code, Codex, Antigravity) into workspaces.
        for summary in &summaries {
            let ws_id = if summary.workspace.is_empty() {
                "default".to_owned()
            } else {
                summary.workspace.clone()
            };
            let mut chat_val = json!({
                "id": summary.id,
                "label": summary.title,
                "state": summary.state,
                "updatedAt": summary.updated_ms,
                "agent": summary.agent.as_str(),
            });
            if summary.state == "running" {
                if let Some(session) = self.runtime.agents.get_session(&summary.id) {
                    chat_val["activity"] = json!(session.lock().activity());
                }
            }
            if let Some(existing) = workspaces
                .iter_mut()
                .find(|w| w.get("id").and_then(Value::as_str) == Some(ws_id.as_str()))
            {
                if let Some(chats) = existing.get_mut("chats").and_then(Value::as_array_mut) {
                    chats.push(chat_val);
                    chats.sort_by_key(|c| {
                        std::cmp::Reverse(c.get("updatedAt").and_then(Value::as_i64).unwrap_or(0))
                    });
                }
            } else {
                workspaces.push(json!({
                    "id": ws_id,
                    "title": file_name(&ws_id),
                    "host": Value::Null,
                    "chats": [chat_val],
                }));
            }
        }

        for path in self.projects.borrow_and_update().iter() {
            if !workspaces.iter().any(|ws| ws["id"] == *path) {
                workspaces.push(json!({
                    "id": path, "title": file_name(path), "host": Value::Null,
                    "chats": [], "added": true,
                }));
            }
        }

        message["type"] = "overview".into();
        message["reachable"] = json!(cursor_reachable || any_agent);
        message["cursor"] = json!(cursor_reachable);
        message["agents"] = json!(availability);
        message["workspaces"] = Value::Array(workspaces);
        self.relabel().await?;
        self.wire.send(message).await
    }

    /// Sends only the rows that changed, and nothing when nothing did.
    pub(super) async fn publish(&mut self) -> Result<()> {
        if self.chat.as_ref().is_some_and(|c| c.agent.is_some()) {
            return self.publish_agent().await;
        }
        let read_only = self.is_read_only();
        let Some(chat) = &mut self.chat else {
            return Ok(());
        };
        let mode = chat.mode();
        let mut status = chat.transcript.status();
        status["type"] = "chat".into();
        status["session"] = json!(chat.session());
        status["draft"] = match &chat.place {
            Place::Draft(workspace) => json!(workspace),
            Place::Session(_) => Value::Null,
        };
        status["open"] = json!(!chat.fresh || chat.session().is_none());
        status["mode"] = json!(MODES.iter().find(|(_, it)| *it == mode).map(|(id, _)| id));
        status["model"] = json!(chat.shown.as_ref().map(|(model, _)| &model.label));
        status["modelId"] = json!(chat.shown.as_ref().map(|(model, _)| &model.id));
        status["modelName"] = json!(chat.shown.as_ref().map(|(model, _)| &model.name));
        status["tuning"] = json!(chat.shown.as_ref().map(|(_, tuning)| tuning));
        status["readOnly"] = json!(read_only);
        if read_only {
            status["canSendText"] = json!(
                chat.kept.is_some()
                    && chat
                        .session()
                        .is_some_and(|id| self.overview.borrow().can_send_ssh_text(id))
            );
        }
        status["checkpointRev"] = json!(chat.checkpoint_rev.load(Ordering::Relaxed));
        status["retry"] = json!(chat
            .session()
            .and_then(|session| self.runtime.sessions.retry(session)));
        {
            let overview = self.runtime.overview.borrow();
            self.runtime
                .queues
                .project(chat.session(), &mut status, &overview);
        }
        chat.transcript.flush_markdown();
        let rows = chat.transcript.rows();
        if let Some(message) = delta(&mut chat.sent, rows, status) {
            self.wire.send(message).await?;
        }
        Ok(())
    }

    async fn publish_agent(&mut self) -> Result<()> {
        let Some(chat) = &mut self.chat else {
            return Ok(());
        };
        if let Some(changes) = &mut chat.agent_notify {
            if !changes.has_changed().unwrap_or(true) {
                if let (Place::Session(id), Some((rows, last))) = (&chat.place, &mut chat.sent) {
                    // Queue ownership can change in another browser without a CLI event.
                    let changed = {
                        let overview = self.runtime.overview.borrow();
                        self.runtime.queues.project(Some(id), last, &overview)
                    };
                    if changed {
                        self.wire.send(frame(last, rows.len(), &[])).await?;
                    }
                    return Ok(());
                }
            }
            // Mark the version before the snapshot. An event racing the read
            // will remain visible on the next tick.
            changes.borrow_and_update();
        }
        let agent = chat.agent.expect("publish_agent called for agent chat");
        let (from, rows, mut status, open, mode, model, selected, effort, checkpoint_rev) =
            if let Some(shared) = &chat.agent_session {
                let previous = chat
                    .sent
                    .as_ref()
                    .map_or(&[][..], |(rows, _)| rows.as_slice());
                let (from, snap) = shared.lock().snapshot_after(previous);
                (
                    from,
                    snap.rows,
                    snap.status,
                    snap.open,
                    snap.mode,
                    snap.model,
                    snap.selected_model,
                    snap.effort,
                    snap.checkpoint_rev,
                )
            } else {
                (
                    0,
                    Vec::new(),
                    chat.transcript.status(),
                    true,
                    chat.agent_mode.clone(),
                    None,
                    chat.agent_model.clone(),
                    chat.agent_effort.clone(),
                    0,
                )
            };

        status["type"] = "chat".into();
        status["session"] = json!(chat.session());
        status["draft"] = match &chat.place {
            Place::Draft(workspace) => json!(workspace),
            Place::Session(_) => Value::Null,
        };
        if !self.grant.desktop {
            if let Some(status) = status.as_object_mut() {
                status.remove("codexQueue");
            }
        }
        status["open"] = json!(open);
        status["agent"] = json!(agent.as_str());
        status["mode"] = json!(mode.as_deref().unwrap_or(match agent {
            AgentKind::ClaudeCode => "default",
            AgentKind::Codex => "on-request",
            AgentKind::Antigravity => "default",
            AgentKind::Opencode => "build",
        }));
        if let Some(selected) = &selected {
            status["modelId"] = json!(selected.id);
            status["model"] = json!(selected.label);
            status["modelName"] = json!(selected.name);
        } else {
            status["modelId"] = json!(model);
            status["model"] = json!(model);
            status["modelName"] = json!(model);
        }
        let choices =
            self.runtime
                .agents
                .effort_choices_now(agent, chat.session(), selected.as_ref());
        status["tuning"] = if choices.is_empty() {
            Value::Null
        } else {
            let usual = if agent == AgentKind::Codex {
                self.runtime
                    .agents
                    .codex_effort_model(chat.session(), selected.as_ref())
                    .and_then(|model| model.effort.usual)
            } else {
                selected
                    .as_ref()
                    .and_then(|model| model.effort.usual.clone())
            };
            let current = effort
                .as_deref()
                .filter(|id| choices.iter().any(|choice| choice["id"] == *id))
                .or(usual.as_deref());
            let selected = choices
                .iter()
                .find(|choice| choice["id"].as_str() == current);
            json!({"effort":{
                "items": choices,
                "usual": usual,
                "now": selected.map(|choice| &choice["id"]),
                "label": selected.map(|choice| &choice["label"]),
            }})
        };
        status["readOnly"] = json!(false);
        status["checkpointRev"] = json!(checkpoint_rev);
        status["retry"] = Value::Null;

        {
            let overview = self.runtime.overview.borrow();
            self.runtime
                .queues
                .project(chat.session(), &mut status, &overview);
        }
        if let Some(message) = apply_tail(&mut chat.sent, from, rows, status) {
            self.wire.send(message).await?;
        }
        Ok(())
    }
}

fn delta(sent: &mut Option<(Vec<Row>, Value)>, rows: &[Row], status: Value) -> Option<Value> {
    let from = sent.as_ref().map_or(0, |(previous, _)| {
        rows.iter()
            .zip(previous)
            .take_while(|(a, b)| a == b)
            .count()
    });
    apply_tail(sent, from, rows[from..].to_vec(), status)
}

fn apply_tail(
    sent: &mut Option<(Vec<Row>, Value)>,
    from: usize,
    tail: Vec<Row>,
    status: Value,
) -> Option<Value> {
    if let Some((previous, last)) = sent {
        if tail.is_empty() && previous.len() == from && *last == status {
            return None;
        }
        let message = frame(&status, from, &tail);
        previous.truncate(from);
        previous.extend(tail);
        *last = status;
        Some(message)
    } else {
        let message = frame(&status, 0, &tail);
        *sent = Some((tail, status));
        Some(message)
    }
}

fn frame(status: &Value, from: usize, tail: &[Row]) -> Value {
    let mut message = status.clone();
    message["from"] = json!(from);
    message["rows"] = json!(tail);
    message
}

#[test]
fn streaming_keeps_the_settled_prefix_allocations_and_can_truncate() {
    let mut t = crate::remote::transcript::Transcript::default();
    t.said("original");
    let mut sent = None;
    delta(&mut sent, t.rows(), json!({})).unwrap();
    let ptr = sent.as_ref().unwrap().0[0].text().as_ptr();
    t.wrote("next");
    assert_eq!(delta(&mut sent, t.rows(), json!({})).unwrap()["from"], 1);
    assert_eq!(sent.as_ref().unwrap().0[0].text().as_ptr(), ptr);
    assert_eq!(delta(&mut sent, &[], json!({})).unwrap()["from"], 0);
    assert!(sent.unwrap().0.is_empty());
}

#[test]
fn agent_status_updates_copy_no_history() {
    let mut session = crate::remote::agents::AgentSessionState::new(
        "a".into(),
        AgentKind::Codex,
        "/p".into(),
        "chat".into(),
    );
    session.transcript.said("first");
    let previous = session.snapshot();
    let (from, status) = session.snapshot_after(&previous.rows);
    assert_eq!(from, 1);
    assert!(status.rows.is_empty());
    session.transcript.wrote("second");
    let (from, next) = session.snapshot_after(&previous.rows);
    assert_eq!(from, 1);
    assert_eq!(next.rows.len(), 1);
}
