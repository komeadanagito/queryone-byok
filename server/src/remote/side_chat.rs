//! Runs isolated, non-polluting side Q&A prompts with separate in-memory per-session history.
use std::{
    collections::{HashMap, VecDeque},
    fmt::Write,
    sync::Arc,
    time::Duration,
};

use futures_util::StreamExt;
use parking_lot::Mutex;
use serde::Serialize;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

use crate::{
    config::{ProviderConfig, ProviderKind},
    model::{
        ContentPart, ModelConfig, ModelInvocation, ModelRequest, ModelSpec, ProjectedContent,
        ProjectedMessage, PromptSpec, ProviderType, Role,
    },
    provider::{build_provider, custom_headers, ModelEvent},
    store::Store,
    Error, Result,
};

use super::transcript::Row;

const MAX_TURNS_PER_SESSION: usize = 20;
const MAX_SESSIONS: usize = 128;
const MAX_PRIOR_CONTEXT_TURNS: usize = 6;
const MAX_CONTEXT_BYTES: usize = 6 * 1024;
const MAX_SELECTION_BYTES: usize = 8 * 1024;
const MAX_SIDE_CHAT_OUTPUT_TOKENS: u64 = 1024;
const SIDE_CHAT_TIMEOUT: Duration = Duration::from_secs(60);

const SIDE_CHAT_INSTRUCTIONS: &str = "\
You are a concise, read-only side Q&A assistant for an active coding session.\n\
Answer the user's side question directly using the optional selected snippet and read-only session context.\n\
This side conversation is completely isolated from the main agent session: do not claim to have edited files, run commands, or changed the main conversation.";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct SideChatTurn {
    pub id: String,
    pub question: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selection: Option<String>,
    pub answer: String,
    pub model: String,
    pub created_at_ms: i64,
}

#[derive(Debug)]
pub(super) enum SideChatError {
    EmptyQuestion,
    NoModel,
    Provider(Error),
}

impl From<Error> for SideChatError {
    fn from(error: Error) -> Self {
        Self::Provider(error)
    }
}

#[derive(Default)]
struct StoreState {
    order: VecDeque<String>,
    sessions: HashMap<String, VecDeque<SideChatTurn>>,
}

/// Keeps side-chat Q&A history strictly in memory per session so canonical conversation
/// checkpoints and upstream prefix caches are never touched.
#[derive(Clone, Default)]
pub(super) struct SideChatStore {
    inner: Arc<Mutex<StoreState>>,
}

impl SideChatStore {
    pub(super) fn history(&self, session_id: &str) -> Vec<SideChatTurn> {
        let guard = self.inner.lock();
        guard
            .sessions
            .get(session_id)
            .map(|turns| turns.iter().cloned().collect())
            .unwrap_or_default()
    }

    pub(super) fn record(&self, session_id: &str, turn: SideChatTurn) {
        let mut guard = self.inner.lock();
        if !guard.sessions.contains_key(session_id) {
            while guard.sessions.len() >= MAX_SESSIONS {
                if let Some(evicted) = guard.order.pop_front() {
                    guard.sessions.remove(&evicted);
                } else {
                    break;
                }
            }
            guard.order.push_back(session_id.to_owned());
        }
        let turns = guard.sessions.entry(session_id.to_owned()).or_default();
        while turns.len() >= MAX_TURNS_PER_SESSION {
            turns.pop_front();
        }
        turns.push_back(turn);
    }

    #[cfg(test)]
    pub(super) fn session_count(&self) -> usize {
        self.inner.lock().sessions.len()
    }
}

fn truncate_utf8(input: &str, max_bytes: usize) -> (&str, bool) {
    if input.len() <= max_bytes {
        return (input, false);
    }
    let mut end = max_bytes;
    while end > 0 && !input.is_char_boundary(end) {
        end -= 1;
    }
    (&input[..end], true)
}

/// Extracts a bounded, read-only excerpt of recent human/assistant rows for side Q&A context.
pub(super) fn summarize_readonly_context(rows: &[Row]) -> Option<String> {
    let mut entries = Vec::new();
    for row in rows {
        match row.kind() {
            "human" => {
                let text = row.text().trim();
                if !text.is_empty() {
                    entries.push(format!("User: {text}"));
                }
            }
            "assistant" => {
                let text = row.text().trim();
                if !text.is_empty() {
                    entries.push(format!("Assistant: {text}"));
                }
            }
            _ => {}
        }
    }
    if entries.is_empty() {
        return None;
    }
    let mut kept = Vec::new();
    let mut total = 0usize;
    for entry in entries.into_iter().rev() {
        let needed = entry.len() + 2;
        if total + needed > MAX_CONTEXT_BYTES && !kept.is_empty() {
            break;
        }
        if entry.len() > MAX_CONTEXT_BYTES {
            let (cut, _) = truncate_utf8(&entry, MAX_CONTEXT_BYTES);
            kept.push(format!("{cut}…"));
            break;
        }
        total += needed;
        kept.push(entry);
    }
    kept.reverse();
    Some(kept.join("\n\n"))
}

/// Builds an isolated one-shot user prompt combining optional read-only context, selected snippet,
/// and the side question.
pub(super) fn build_prompt(
    question: &str,
    selection: Option<&str>,
    readonly_context: Option<&str>,
) -> String {
    let mut out = String::new();
    if let Some(ctx) = readonly_context
        .map(str::trim)
        .filter(|text| !text.is_empty())
    {
        let (excerpt, cut) = truncate_utf8(ctx, MAX_CONTEXT_BYTES);
        let _ = writeln!(&mut out, "## Read-Only Session Context\n{excerpt}");
        if cut {
            let _ = writeln!(&mut out, "(context truncated)");
        }
        out.push('\n');
    }
    if let Some(snippet) = selection.map(str::trim).filter(|text| !text.is_empty()) {
        let (excerpt, cut) = truncate_utf8(snippet, MAX_SELECTION_BYTES);
        let _ = writeln!(&mut out, "## Selected Snippet\n```\n{excerpt}\n```");
        if cut {
            let _ = writeln!(&mut out, "(selection truncated)");
        }
        out.push('\n');
    }
    let _ = write!(&mut out, "## Question\n{}", question.trim());
    out
}

/// Builds a provider-independent `ModelRequest` seeded only with prior in-memory side-chat turns
/// and the current isolated prompt—never referencing canonical main-session history.
pub(super) fn build_request(
    model_id: &str,
    prior_turns: &[SideChatTurn],
    question: &str,
    selection: Option<&str>,
    readonly_context: Option<&str>,
) -> ModelRequest {
    let start = prior_turns.len().saturating_sub(MAX_PRIOR_CONTEXT_TURNS);
    let mut history = Vec::with_capacity((prior_turns.len() - start) * 2 + 1);
    for (index, turn) in prior_turns[start..].iter().enumerate() {
        let prev_user = build_prompt(&turn.question, turn.selection.as_deref(), None);
        history.push(ProjectedMessage {
            message_id: format!("side-u-{index}-{}", turn.id),
            role: Role::User,
            content: ProjectedContent::Parts(vec![ContentPart::Text { text: prev_user }]),
        });
        history.push(ProjectedMessage {
            message_id: format!("side-a-{index}-{}", turn.id),
            role: Role::Assistant,
            content: ProjectedContent::Assistant {
                text: turn.answer.clone(),
                thinking: String::new(),
                replay_state: None,
                calls: Vec::new(),
            },
        });
    }
    let prompt_text = build_prompt(question, selection, readonly_context);
    history.push(ProjectedMessage {
        message_id: format!("side-q-{}", Uuid::new_v4().simple()),
        role: Role::User,
        content: ProjectedContent::Parts(vec![ContentPart::Text { text: prompt_text }]),
    });

    ModelRequest {
        prompt: PromptSpec {
            instructions: SIDE_CHAT_INSTRUCTIONS.to_owned(),
            tools: Vec::new(),
        },
        model: ModelSpec::new(model_id),
        history,
    }
}

fn select_model(models: Vec<ModelConfig>, preferred: Option<&str>) -> Option<ModelConfig> {
    let usable: Vec<ModelConfig> = models
        .into_iter()
        .filter(|m| {
            m.provider_type() != ProviderType::Plugin
                && !m.base_url.trim().is_empty()
                && !m.model_id.trim().is_empty()
        })
        .collect();
    if let Some(pref) = preferred.map(str::trim).filter(|s| !s.is_empty()) {
        if let Some(found) = usable
            .iter()
            .find(|m| m.model_hash == pref || m.model_id == pref || m.display_name == pref)
        {
            return Some(found.clone());
        }
    }
    usable.into_iter().next()
}

fn provider_kind(provider_type: ProviderType) -> Result<ProviderKind> {
    match provider_type {
        ProviderType::OpenAiChat => Ok(ProviderKind::OpenAiChat),
        ProviderType::OpenAiResponses => Ok(ProviderKind::OpenAiResponses),
        ProviderType::Anthropic => Ok(ProviderKind::Anthropic),
        ProviderType::Plugin => Err(Error::Config(
            "plugin models are not supported for direct side-chat requests".into(),
        )),
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Executes an isolated one-shot side Q&A against a configured provider model and appends
/// the result exclusively to the in-memory `SideChatStore`.
#[allow(clippy::too_many_arguments)]
pub(super) async fn ask(
    side_chats: &SideChatStore,
    store: Option<&Store>,
    session_id: &str,
    question: &str,
    selection: Option<&str>,
    readonly_context: Option<&str>,
    preferred_model: Option<&str>,
    cancel: CancellationToken,
) -> std::result::Result<SideChatTurn, SideChatError> {
    let question = question.trim();
    if question.is_empty() {
        return Err(SideChatError::EmptyQuestion);
    }
    let selection = selection
        .map(str::trim)
        .filter(|text| !text.is_empty())
        .map(ToOwned::to_owned);
    let Some(store) = store else {
        return Err(SideChatError::NoModel);
    };
    let configured = store.configured_models().await?;
    let Some(model) = select_model(configured, preferred_model) else {
        return Err(SideChatError::NoModel);
    };

    let prior = side_chats.history(session_id);
    // Synthetic conversation id keeps side Q&A prompt cache keys isolated from the main chat.
    let ephemeral_conv = format!("side-chat:{session_id}:{}", Uuid::new_v4().simple());
    let mut request = build_request(
        &model.model_id,
        &prior,
        question,
        selection.as_deref(),
        readonly_context,
    );
    // Keep side Q&A mechanical and fast without inheriting main-agent thinking defaults.
    request.model.reasoning.enabled = false;
    model.configure(&mut request.model);
    request.model.model_id = model.model_id.clone();

    let kind = provider_kind(model.provider_type())?;
    let request_url = model.request_url()?;
    let headers = if model.custom_headers_enabled {
        custom_headers(&model.custom_headers, &ephemeral_conv)?
    } else {
        reqwest::header::HeaderMap::new()
    };
    let config = ProviderConfig {
        kind,
        request_url,
        api_key: model.api_key.clone(),
        custom_headers: headers,
        max_output_tokens: model
            .max_output_tokens()
            .map(|limit| limit.min(MAX_SIDE_CHAT_OUTPUT_TOKENS))
            .or(Some(MAX_SIDE_CHAT_OUTPUT_TOKENS)),
        request_timeout: SIDE_CHAT_TIMEOUT,
        allowed_body_fields: None,
    };
    let provider = build_provider(&config)?;
    let invocation = ModelInvocation {
        call_id: format!("side-call-{}", Uuid::new_v4().simple()),
        run_id: format!("side-run-{}", Uuid::new_v4().simple()),
        conversation_id: ephemeral_conv,
        provider_call_index: 0,
        request,
    };

    let mut stream = provider.stream(invocation, cancel);
    let mut answer = String::new();
    while let Some(item) = stream.next().await {
        match item? {
            ModelEvent::TextDelta(delta) => answer.push_str(&delta),
            ModelEvent::Done(_) => break,
            _ => {}
        }
    }

    let turn = SideChatTurn {
        id: Uuid::new_v4().to_string(),
        question: question.to_owned(),
        selection,
        answer: answer.trim().to_owned(),
        model: model.display_name,
        created_at_ms: now_ms(),
    };
    side_chats.record(session_id, turn.clone());
    Ok(turn)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{
        CanonicalMessage, ConversationId, ModelConfigInput, ModelType, Origin, OPENAI_CHAT_ENDPOINT,
    };

    async fn temp_store() -> Store {
        let dir = tempfile::tempdir().unwrap().keep();
        let url = format!("sqlite://{}", dir.join("side-chat.db").display());
        Store::connect(&url).await.unwrap()
    }

    async fn add_openai_model(store: &Store, base_url: &str, display_name: &str) -> ModelConfig {
        store
            .create_model(&ModelConfigInput {
                supports_images: false,
                sort_order: 0,
                display_name: display_name.into(),
                group_name: None,
                model_type: ModelType::OpenAi,
                base_url: base_url.into(),
                use_full_url: true,
                api_key: "test-key".into(),
                tooltip_data: "side".into(),
                model_id: "gpt-4o-mini".into(),
                reasoning_effort: None,
                openai_endpoint: OPENAI_CHAT_ENDPOINT.into(),
                openai_extra_params_enabled: false,
                openai_extra_params: serde_json::json!({}),
                custom_headers_enabled: false,
                custom_headers: serde_json::json!({}),
                anthropic_extra_params_enabled: false,
                anthropic_extra_params: serde_json::json!({}),
                context_window_tokens: Some(128_000),
                max_completion_tokens: Some(2048),
                anthropic_max_tokens: None,
                anthropic_thinking_effort: None,
                thinking_budget_tokens: None,
            })
            .await
            .unwrap()
    }

    #[test]
    fn prompt_includes_readonly_context_selection_and_question() {
        let prompt = build_prompt(
            "Why does this loop break?",
            Some("for x in items { break; }"),
            Some("User: fix loop\n\nAssistant: inspecting items"),
        );
        assert!(prompt.contains("## Read-Only Session Context"));
        assert!(prompt.contains("inspecting items"));
        assert!(prompt.contains("## Selected Snippet"));
        assert!(prompt.contains("for x in items { break; }"));
        assert!(prompt.contains("## Question\nWhy does this loop break?"));
    }

    #[test]
    fn side_chat_store_isolates_sessions_and_bounds_history() {
        let store = SideChatStore::default();
        for i in 0..(MAX_TURNS_PER_SESSION + 5) {
            store.record(
                "sess-a",
                SideChatTurn {
                    id: format!("t-{i}"),
                    question: format!("q-{i}"),
                    selection: None,
                    answer: format!("a-{i}"),
                    model: "m".into(),
                    created_at_ms: i as i64,
                },
            );
        }
        store.record(
            "sess-b",
            SideChatTurn {
                id: "b-1".into(),
                question: "other".into(),
                selection: None,
                answer: "isolated".into(),
                model: "m".into(),
                created_at_ms: 1,
            },
        );
        let hist_a = store.history("sess-a");
        assert_eq!(hist_a.len(), MAX_TURNS_PER_SESSION);
        assert_eq!(hist_a.first().unwrap().id, "t-5");
        assert_eq!(hist_a.last().unwrap().id, "t-24");

        let hist_b = store.history("sess-b");
        assert_eq!(hist_b.len(), 1);
        assert_eq!(hist_b[0].answer, "isolated");
        assert_eq!(store.session_count(), 2);
    }

    #[tokio::test]
    async fn ask_refuses_gracefully_when_no_model_is_configured() {
        let store = temp_store().await;
        let side_chats = SideChatStore::default();
        let err = ask(
            &side_chats,
            Some(&store),
            "main-1",
            "Explain this",
            None,
            None,
            None,
            CancellationToken::new(),
        )
        .await
        .unwrap_err();
        assert!(matches!(err, SideChatError::NoModel));
        assert!(side_chats.history("main-1").is_empty());
    }

    #[tokio::test]
    async fn ask_answers_with_separate_cache_key_and_never_modifies_canonical_history() {
        let store = temp_store().await;
        let main_conv = ConversationId::new("main-conv-1");
        let main_cp = store
            .import_checkpoint(
                &main_conv,
                &[CanonicalMessage::text(
                    "m-1",
                    Role::User,
                    Origin::User,
                    "original user turn",
                )],
            )
            .await
            .unwrap();

        let (tx, mut rx) = tokio::sync::mpsc::channel(4);
        let app = axum::Router::new().fallback(
            move |axum::Json(body): axum::Json<serde_json::Value>| {
                let tx = tx.clone();
                async move {
                    tx.send(body).await.unwrap();
                    let sse = concat!(
                        "data: {\"id\":\"cmpl-1\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"It returns early.\"}}]}\n\n",
                        "data: {\"id\":\"cmpl-1\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}\n\n",
                        "data: [DONE]\n\n"
                    );
                    ([("content-type", "text/event-stream")], sse)
                }
            },
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!(
            "http://{}/v1/chat/completions",
            listener.local_addr().unwrap()
        );
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        add_openai_model(&store, &url, "Quick Side Model").await;
        let side_chats = SideChatStore::default();

        let reply = ask(
            &side_chats,
            Some(&store),
            main_conv.as_str(),
            "What does this do?",
            Some("return Ok(());"),
            Some("User: original user turn"),
            None,
            CancellationToken::new(),
        )
        .await
        .unwrap();

        assert_eq!(reply.answer, "It returns early.");
        assert_eq!(reply.model, "Quick Side Model");
        assert_eq!(reply.selection.as_deref(), Some("return Ok(());"));

        // Upstream saw an isolated prompt_cache_key, never the main conversation's key.
        let body = rx.recv().await.unwrap();
        let cache_key = body["prompt_cache_key"].as_str().unwrap();
        assert_ne!(cache_key, main_conv.as_str());
        assert!(cache_key.starts_with("side-chat:main-conv-1:"));
        assert!(body.get("tools").is_none());

        // Main conversation's canonical checkpoint & history remain untouched.
        let messages = store.load_checkpoint_messages(main_cp).await.unwrap();
        assert_eq!(messages.len(), 1);
        assert_eq!(messages[0].message_id, "m-1");

        // Follow-up side question sees prior side-chat history in memory.
        let _ = ask(
            &side_chats,
            Some(&store),
            main_conv.as_str(),
            "Any edge cases?",
            None,
            None,
            None,
            CancellationToken::new(),
        )
        .await
        .unwrap();
        let second_body = rx.recv().await.unwrap();
        let sent_messages = second_body["messages"].as_array().unwrap();
        // system + prior user + prior assistant + new user = 4 messages
        assert_eq!(sent_messages.len(), 4);
        assert_eq!(side_chats.history(main_conv.as_str()).len(), 2);

        server.abort();
    }
}
