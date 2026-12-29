//! Submits desktop follow-ups to Codex's own queue while another client owns the thread.
use super::*;
use std::collections::HashSet;

pub(super) fn confirmed_inputs(turns: &[Value]) -> HashSet<String> {
    turns
        .iter()
        .flat_map(|turn| turn["items"].as_array().into_iter().flatten())
        .filter(|item| item["type"] == "userMessage")
        .filter_map(|item| item["clientId"].as_str().map(str::to_owned))
        .collect()
}

// Only the preview belongs in a chat update. Native inputs can include entire image data URLs.
fn preview(submission: &Value) -> Option<Value> {
    let id = submission["clientUserMessageId"].as_str()?;
    let input = submission["input"].as_array()?;
    let text = input
        .iter()
        .filter(|part| part["type"] == "text")
        .filter_map(|part| part["text"].as_str())
        .collect::<Vec<_>>()
        .join("\n");
    let images = input
        .iter()
        .filter(|part| matches!(part["type"].as_str(), Some("image" | "localImage")))
        .count();
    let preview = text.chars().take(512).collect::<String>();
    Some(json!({"id":id, "text":preview, "images":images}))
}

impl CodexDriver {
    pub(in crate::remote::agents) async fn queue_if_external(
        &self,
        id: &str,
        shared: &SharedSession,
        prompt: Prompt<'_>,
    ) -> Result<bool> {
        let running = {
            let session = shared.lock();
            if !session.observing_codex || session.rewound() {
                return Ok(false);
            }
            session.external_codex_running()
        };
        if !running {
            // An idle history can still be open in the TUI. Only this precise
            // pre-turn refusal establishes that another writer owns this thread.
            match self.resume(id, shared).await {
                Ok(()) => return Ok(false),
                Err(Error::Provider(message))
                    if message == format!("codex: thread {id} already has an active writer") => {}
                Err(error) => return Err(error),
            }
        }

        let rpc = self.ensure_connected().await?;
        let client_id = uuid::Uuid::new_v4().to_string();
        let params = json!({
            "threadId": id, "clientUserMessageId": client_id, "input": prompt.content(AgentKind::Codex)
        });
        prompt.authorize()?;
        let response = rpc
            .request("thread/queue/add", params)
            .await
            .map_err(|error| Error::Provider(format!("codex: thread/queue/add failed: {error}")))?;
        let submission = &response["queuedSubmission"];
        let entry = preview(submission)
            .filter(|item| {
                item["id"] == client_id
                    && submission["id"].as_str().is_some_and(|id| !id.is_empty())
            })
            .ok_or_else(|| {
                Error::Provider("codex: thread/queue/add did not confirm this message".into())
            })?;
        let mut session = shared.lock();
        session.codex_queue.push(entry);
        session.bump();
        Ok(true)
    }

    // Queue edits and cancellations have no rollout record. Keep their polling
    // independent so a slow list request cannot hold up live terminal output.
    pub(in crate::remote::agents) async fn follow_queues(&self) {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(1)).await;
            let sessions = self.state.sessions.lock().clone();
            for (id, shared) in sessions {
                let pending = {
                    let session = shared.lock();
                    !session.codex_queue.is_empty()
                        && !session.rewound()
                        && session.notify.receiver_count() > 0
                };
                if pending {
                    self.refresh_queue(&id, &shared).await;
                }
            }
        }
    }

    pub(super) async fn refresh_queue(&self, id: &str, shared: &SharedSession) {
        let before = shared.lock().codex_queue.clone();
        let Ok(rpc) = self.ensure_connected().await else {
            return;
        };
        let Ok(response) = rpc
            .request("thread/queue/list", json!({"threadId":id}))
            .await
        else {
            return;
        };
        let Some(data) = response["data"].as_array() else {
            return;
        };
        let queued = data.iter().filter_map(preview).collect::<Vec<_>>();
        let mut session = shared.lock();
        // A submission acknowledged while the list was in flight wins over the older snapshot.
        if !session.rewound() && session.codex_queue == before && before != queued {
            session.codex_queue = queued;
            session.bump();
        }
    }
}
