//! Serves one local Agent workspace to loopback clients and independently authorized phones.
mod alerts;
mod comments;
mod cursor_revert;
mod directories;
mod publish;
mod pull_requests;
mod queue;
use queue::{Message as QueuedMessage, Queues, Settings};
use std::{
    collections::{BTreeSet, VecDeque},
    pin::Pin,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc,
    },
    time::Duration,
};

use axum::{
    extract::{State, WebSocketUpgrade},
    http::{header, HeaderMap, StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{Stream, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::sync::{oneshot, watch, Mutex as AsyncMutex};
use tokio_util::sync::CancellationToken;

use crate::{
    cursor::protocol::proto::agent::v1::{self as pb, agent_host_session_event::Event},
    store::Store,
    Error, Result,
};

use super::{
    access::{Access, Claim},
    agents::{terminal::TerminalReplayStore, AgentHub, AgentKind, Prompt, SharedSession},
    checkpoint::{self, RevertTarget, TurnCheckpoint},
    git, handoff,
    images::{Chunk, ImageError, Uploads},
    models::{set_context, set_effort, Model, Models},
    project_files::{self, Operation, MAX_FILE_BYTES},
    sessions::{self, Overview, Sessions, Verdict},
    side_chat::{self, SideChatError, SideChatStore},
    ssh::Kept,
    transcript::{file_name, Row, Transcript},
    wire::Wire,
    worktree,
};

/// Often enough for text to flow, seldom enough for a slow connection.
const PUBLISH_INTERVAL: Duration = Duration::from_millis(40);
const REATTACH_INTERVAL: Duration = Duration::from_millis(750);
// Cloudflare drops connections that stay silent for 100 seconds.
const PING_INTERVAL: Duration = Duration::from_secs(30);
const AUTH_TIMEOUT: Duration = Duration::from_secs(5);
const MAX_MESSAGE_BYTES: usize = 256 * 1024;
const MAX_PENDING_REPLIES: usize = 64;

/// Internal header injected only by `tunnel.rs` for requests arriving over the
/// authenticated reverse tunnel (never trusted from external callers).
pub(super) const TUNNEL_AUTH_HEADER: &str = "x-byok-tunnel-auth";

#[derive(Clone)]
pub(super) struct Workspace {
    sessions: Sessions,
    agents: AgentHub,
    models: Models,
    store: Option<Store>,
    side_chats: SideChatStore,
    terminals: TerminalReplayStore,
    overview: watch::Sender<Overview>,
    projects: watch::Sender<BTreeSet<String>>,
    queues: Queues,
    pub(super) stop: CancellationToken,
}

impl Workspace {
    pub(super) fn new(sessions: Sessions, agents: AgentHub, models: Models) -> Self {
        Self {
            sessions,
            agents,
            models,
            store: None,
            side_chats: SideChatStore::default(),
            terminals: TerminalReplayStore::default(),
            overview: watch::channel(Overview::default()).0,
            projects: watch::channel(BTreeSet::new()).0,
            queues: Queues::default(),
            stop: CancellationToken::new(),
        }
    }

    pub(super) fn with_store(mut self, store: Store) -> Self {
        self.store = Some(store);
        self
    }

    pub(super) async fn follow(self) {
        tokio::select! {
            biased;
            () = self.stop.cancelled() => {}
            () = self.sessions.follow(&self.overview) => {}
            () = self.agents.follow() => {}
        }
    }
}

#[derive(Clone)]
pub(super) struct Phones {
    lan: bool,
    workspace: Workspace,
    access: Arc<Access>,
    tunnel_secret: String,
}

impl Phones {
    pub(super) fn new(access: Arc<Access>, workspace: Workspace) -> Self {
        Self {
            workspace,
            access,
            lan: false,
            tunnel_secret: uuid::Uuid::new_v4().simple().to_string(),
        }
    }

    pub(super) fn discard_expired(&self) {
        self.workspace.queues.discard_expired();
    }

    pub(super) fn overview(&self) -> watch::Ref<'_, Overview> {
        self.workspace.overview.borrow()
    }

    pub(super) fn agents(&self) -> &AgentHub {
        &self.workspace.agents
    }

    pub fn tunnel_secret(&self) -> &str {
        &self.tunnel_secret
    }
}

#[derive(Clone)]
struct Grant {
    desktop: bool,
    // Removing one device pauses its work for review. Closing the entire network
    // generation discards its undelivered messages before phones can reconnect.
    session: CancellationToken,
    generation: CancellationToken,
}

impl Grant {
    fn local(stop: CancellationToken) -> Self {
        Self {
            desktop: true,
            session: stop.clone(),
            generation: stop,
        }
    }

    fn is_cancelled(&self) -> bool {
        self.generation.is_cancelled() || self.session.is_cancelled()
    }
}

const NATIVE_ORIGINS: [&str; 2] = ["https://app.queryone.local", "capacitor://localhost"];

pub(super) fn lan_router(mut phones: Phones) -> Router {
    use axum::http::{HeaderValue, Method};
    use tower_http::cors::CorsLayer;

    phones.lan = true;
    router(phones).layer(
        CorsLayer::new()
            .allow_origin(NATIVE_ORIGINS.map(HeaderValue::from_static))
            .allow_methods([Method::GET, Method::POST])
            .allow_headers([header::CONTENT_TYPE, header::AUTHORIZATION])
            .allow_private_network(true),
    )
}

/// Kept apart from the management router: a tunnel reaches everything here.
pub(super) fn router(phones: Phones) -> Router {
    queryone_remote_client::assets(false)
        .route("/api/pair", post(pair))
        .route("/api/file", get(file))
        .route("/ws", get(connect))
        .with_state(phones)
}

#[derive(Deserialize)]
struct PairRequest {
    code: String,
    name: String,
    /// The install id the phone or browser keeps, by which a re-pairing is
    /// one device rather than another entry.
    device: Option<String>,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum PairAction {
    Claim {
        claim: String,
        #[serde(default)]
        cancel: bool,
    },
    Start(PairRequest),
}

async fn pair(
    State(phones): State<Phones>,
    headers: HeaderMap,
    Json(action): Json<PairAction>,
) -> Response {
    if !allowed_origin(&headers, phones.lan) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let trusted = headers
        .get(TUNNEL_AUTH_HEADER)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v == phones.tunnel_secret);
    let access = &phones.access;
    let no_store = [(header::CACHE_CONTROL, "no-store")];
    let result = match action {
        PairAction::Start(request) if !request.code.trim().is_empty() => access
            .pair(&request.code, &request.name, request.device.as_deref())
            .await
            .map(|token| token.map_or(Claim::Gone, Claim::Paired)),
        _ if !trusted => return StatusCode::UNAUTHORIZED.into_response(),
        PairAction::Start(request) => {
            let Some(ticket) = access
                .request(&request.name, request.device.as_deref())
                .await
            else {
                return StatusCode::TOO_MANY_REQUESTS.into_response();
            };
            return (StatusCode::ACCEPTED, no_store, Json(ticket)).into_response();
        }
        PairAction::Claim { claim, cancel } => access.claim(&claim, cancel).await,
    };
    match result {
        Ok(Claim::Paired(token)) => (no_store, Json(json!({"token":token}))).into_response(),
        Ok(Claim::Waiting) => (
            StatusCode::ACCEPTED,
            no_store,
            Json(json!({"pending":true})),
        )
            .into_response(),
        Ok(Claim::Denied) => StatusCode::FORBIDDEN.into_response(),
        Ok(Claim::Gone) => StatusCode::GONE.into_response(),
        Err(error) => {
            tracing::warn!(%error, "cannot keep the paired phone");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

/// A file of an open workspace, for the preview in the conversation. What is
/// not inside one answers 404, so the listing of the machine's files stays
/// the phone's own business.
#[derive(Deserialize)]
pub(super) struct FileQuery {
    path: String,
}

async fn file(
    State(phones): State<Phones>,
    headers: HeaderMap,
    axum::extract::Query(query): axum::extract::Query<FileQuery>,
) -> Response {
    if !allowed_origin(&headers, phones.lan) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let Some(token) = headers
        .get(header::AUTHORIZATION)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.strip_prefix("Bearer "))
    else {
        return StatusCode::UNAUTHORIZED.into_response();
    };
    if phones.access.session(token).await.is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    preview(phones.workspace, query).await
}

pub(super) async fn preview(runtime: Workspace, query: FileQuery) -> Response {
    let Ok(path) = std::fs::canonicalize(&query.path) else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut workspaces = runtime.overview.borrow().workspaces();
    workspaces.extend(runtime.agents.workspaces());
    let inside = workspaces.iter().any(|workspace| {
        std::fs::canonicalize(workspace)
            .map(|root| path.starts_with(root))
            .unwrap_or(false)
    });
    if !inside || !path.is_file() {
        return StatusCode::NOT_FOUND.into_response();
    }
    use tokio::io::AsyncReadExt;
    let Ok(file) = tokio::fs::File::open(&path).await else {
        return StatusCode::NOT_FOUND.into_response();
    };
    let mut bytes = Vec::new();
    if file
        .take(MAX_FILE_BYTES)
        .read_to_end(&mut bytes)
        .await
        .is_err()
    {
        return StatusCode::NOT_FOUND.into_response();
    }
    let content_type = file_content_type(&path, &bytes);
    (
        [
            (header::CONTENT_TYPE, content_type),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response()
}

fn file_content_type(path: &std::path::Path, bytes: &[u8]) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_lowercase)
        .as_deref()
    {
        Some("png") => return "image/png",
        Some("jpg" | "jpeg") => return "image/jpeg",
        Some("gif") => return "image/gif",
        Some("webp") => return "image/webp",
        Some("svg") => return "image/svg+xml",
        Some("pdf") => return "application/pdf",
        _ => {}
    }
    if std::str::from_utf8(bytes).is_ok() {
        "text/plain; charset=utf-8"
    } else {
        "application/octet-stream"
    }
}

pub(super) fn desktop_connection(upgrade: WebSocketUpgrade, workspace: Workspace) -> Response {
    upgrade
        .max_message_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| async move {
            let mut wire = Wire::Browser(Box::new(socket));
            tokio::select! {
                biased;
                () = workspace.stop.cancelled() => {}
                result = Session::new(&mut wire, &workspace, Grant::local(workspace.stop.clone())).run() => {
                    if let Err(error) = result {
                        tracing::debug!(%error, "desktop Agent session ended");
                    }
                }
            }
        })
}

async fn connect(
    State(phones): State<Phones>,
    headers: HeaderMap,
    upgrade: WebSocketUpgrade,
) -> Response {
    if !allowed_origin(&headers, phones.lan) {
        return StatusCode::FORBIDDEN.into_response();
    }
    if phones.access.is_closed() {
        return StatusCode::SERVICE_UNAVAILABLE.into_response();
    }
    upgrade
        .max_message_size(MAX_MESSAGE_BYTES)
        .on_upgrade(move |socket| serve(Wire::Browser(Box::new(socket)), phones, None))
}

/// Guards the endpoints a browser can reach against other sites' pages:
/// simple GETs carry no Origin even when they are same-origin, so a missing
/// one is not a rejection — Sec-Fetch-Site says what the browser knows, and
/// anything but its own site loses. A non-browser client sends neither, and
/// poses no cross-site risk of its own.
fn allowed_origin(headers: &HeaderMap, lan: bool) -> bool {
    let text = |name: header::HeaderName| headers.get(name).and_then(|value| value.to_str().ok());
    if let Some(origin) = text(header::ORIGIN) {
        if lan && NATIVE_ORIGINS.contains(&origin) {
            return true;
        }
        let authority = origin
            .parse::<Uri>()
            .ok()
            .and_then(|origin| origin.authority().map(ToString::to_string));
        return authority.is_some() && authority.as_deref() == text(header::HOST);
    }
    !matches!(
        text(header::HeaderName::from_static("sec-fetch-site")),
        Some("cross-site" | "same-site")
    )
}

/// `place` is the link by which an app finds this computer next time.
pub(super) async fn serve(mut wire: Wire, phones: Phones, place: Option<String>) {
    let generation = phones.access.generation().await;
    let authenticated = tokio::select! {
        biased;
        () = generation.cancelled() => return,
        result = tokio::time::timeout(AUTH_TIMEOUT, authenticate(&mut wire, &phones)) => result,
    };
    let Ok(Some(session)) = authenticated else {
        let _ = wire.send(json!({"type": "unpaired"})).await;
        return;
    };
    let computer = json!({"type": "computer", "name": computer_name(), "link": place});
    if wire.send(computer).await.is_err() {
        return;
    }
    let grant = Grant {
        desktop: false,
        session: (*session).clone(),
        generation,
    };
    tokio::select! {
        biased;
        () = session.cancelled() => {
            // Turned off, it may be on again: only a removed phone has to pair anew.
            if !phones.access.is_closed() {
                let _ = wire.send(json!({"type": "unpaired"})).await;
            }
        }
        result = Session::new(&mut wire, &phones.workspace, grant).run() => {
            if let Err(error) = result {
                tracing::debug!(%error, "phone session ended");
            }
        }
    }
}

/// Tells this computer from a person's others.
fn computer_name() -> String {
    let name = gethostname::gethostname().to_string_lossy().into_owned();
    name.strip_suffix(".local").unwrap_or(&name).to_owned()
}

/// How a phone says who it is: as a message, so it never appears in a URL.
#[derive(Deserialize)]
#[serde(untagged)]
enum Hello {
    Paired { token: String },
    New(PairRequest),
}

async fn authenticate(wire: &mut Wire, phones: &Phones) -> Option<Arc<CancellationToken>> {
    let token = match serde_json::from_str(&wire.receive().await?).ok()? {
        Hello::Paired { token } => token,
        Hello::New(request) => {
            let paired = phones
                .access
                .pair(&request.code, &request.name, request.device.as_deref())
                .await;
            let token = paired
                .inspect_err(|error| tracing::warn!(%error, "cannot keep the paired phone"))
                .ok()??;
            let paired = json!({"type": "paired", "token": token});
            wire.send(paired).await.ok()?;
            token
        }
    };
    phones.access.session(&token).await
}

#[derive(Deserialize)]
#[serde(untagged)]
enum DraftTarget {
    Workspace(String),
    Agent {
        workspace: String,
        #[serde(default, deserialize_with = "draft_agent")]
        agent: Option<AgentKind>,
        #[serde(default)]
        worktree: bool,
        #[serde(default)]
        branch: Option<String>,
    },
}

// None is the native Cursor channel. Never reinterpret an unknown CLI as Cursor.
fn draft_agent<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<AgentKind>, D::Error> {
    match Option::<String>::deserialize(input)?.as_deref() {
        None | Some("cursor") => Ok(None),
        Some(name) => AgentKind::parse(name)
            .map(Some)
            .ok_or_else(|| serde::de::Error::custom("unsupported draft agent")),
    }
}

enum Request {
    Find {
        session: String,
        query: String,
    },
    Overview,
    Ping {
        ts: Option<i64>,
    },
    Attach(String),
    Draft(DraftTarget),
    Fork {
        session: String,
        turn: Option<usize>,
    },
    SideChat {
        session: String,
        question: String,
        selection: Option<String>,
    },
    Command(Command),
}

// Accept both the original externally-tagged protocol ("overview", {"attach":...},
// {"command":{"type":...}}) and top-level typed frames ({"type":"ping"}, {"type":"fork"},
// {"type":"side_chat"}, {"type":"worktree_*"}).
impl<'de> Deserialize<'de> for Request {
    fn deserialize<D>(deserializer: D) -> std::result::Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let value = Value::deserialize(deserializer)?;
        if let Some(tag) = value.as_str() {
            return match tag {
                "overview" => Ok(Self::Overview),
                "ping" => Ok(Self::Ping { ts: None }),
                other => Err(serde::de::Error::custom(format!(
                    "unknown request: {other}"
                ))),
            };
        }
        let Some(obj) = value.as_object() else {
            return Err(serde::de::Error::custom(
                "request must be a string or object",
            ));
        };
        if let Some(kind) = obj.get("type").and_then(Value::as_str) {
            return match kind {
                "ping" => {
                    #[derive(Deserialize)]
                    #[serde(deny_unknown_fields)]
                    struct PingPayload {
                        #[serde(rename = "type")]
                        _kind: String,
                        #[serde(default)]
                        ts: Option<i64>,
                    }
                    let payload: PingPayload =
                        serde_json::from_value(value).map_err(serde::de::Error::custom)?;
                    Ok(Self::Ping { ts: payload.ts })
                }
                "fork" => {
                    #[derive(Deserialize)]
                    #[serde(deny_unknown_fields)]
                    struct ForkPayload {
                        #[serde(rename = "type")]
                        _kind: String,
                        #[serde(default)]
                        session: Option<String>,
                        #[serde(default)]
                        turn: Option<usize>,
                    }
                    let payload: ForkPayload =
                        serde_json::from_value(value).map_err(serde::de::Error::custom)?;
                    Ok(Self::Fork {
                        session: payload.session.unwrap_or_default(),
                        turn: payload.turn,
                    })
                }
                "side_chat" => {
                    #[derive(Deserialize)]
                    #[serde(deny_unknown_fields)]
                    struct SideChatPayload {
                        #[serde(rename = "type")]
                        _kind: String,
                        #[serde(default)]
                        session: Option<String>,
                        question: String,
                        #[serde(default)]
                        selection: Option<String>,
                    }
                    let payload: SideChatPayload =
                        serde_json::from_value(value).map_err(serde::de::Error::custom)?;
                    Ok(Self::SideChat {
                        session: payload.session.unwrap_or_default(),
                        question: payload.question,
                        selection: payload.selection,
                    })
                }
                "worktree_list" | "worktree_create" | "worktree_remove" | "terminal_replay" => {
                    let command: Command =
                        serde_json::from_value(value).map_err(serde::de::Error::custom)?;
                    Ok(Self::Command(command))
                }
                other => Err(serde::de::Error::custom(format!(
                    "unknown typed request: {other}"
                ))),
            };
        }

        #[derive(Deserialize)]
        #[serde(rename_all = "snake_case")]
        enum TaggedRequest {
            Find {
                session: String,
                query: String,
            },
            Overview,
            Ping {
                #[serde(default)]
                ts: Option<i64>,
            },
            Attach(String),
            Draft(DraftTarget),
            Fork {
                #[serde(default)]
                session: Option<String>,
                #[serde(default)]
                turn: Option<usize>,
            },
            SideChat {
                #[serde(default)]
                session: Option<String>,
                question: String,
                #[serde(default)]
                selection: Option<String>,
            },
            Command(Command),
        }

        let parsed: TaggedRequest =
            serde_json::from_value(value).map_err(serde::de::Error::custom)?;
        Ok(match parsed {
            TaggedRequest::Find { session, query } => Self::Find { session, query },
            TaggedRequest::Overview => Self::Overview,
            TaggedRequest::Ping { ts } => Self::Ping { ts },
            TaggedRequest::Attach(id) => Self::Attach(id),
            TaggedRequest::Draft(target) => Self::Draft(target),
            TaggedRequest::Fork { session, turn } => Self::Fork {
                session: session.unwrap_or_default(),
                turn,
            },
            TaggedRequest::SideChat {
                session,
                question,
                selection,
            } => Self::SideChat {
                session: session.unwrap_or_default(),
                question,
                selection,
            },
            TaggedRequest::Command(command) => Self::Command(command),
        })
    }
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "snake_case", deny_unknown_fields)]
enum Command {
    SlashCommands,
    TerminalScreen {
        session: String,
        #[serde(default, rename = "includeOutput")]
        include_output: bool,
    },
    ListDirectories {
        path: Option<String>,
        after: Option<String>,
    },
    AddProject {
        path: String,
    },
    ProjectFiles {
        query: String,
        directory: Option<String>,
    },
    ProjectPreview {
        path: String,
    },
    StartScratch,
    ImageChunk(Chunk),
    ImagePreview {
        id: String,
    },
    ImageCancel {
        id: String,
    },
    Send {
        #[serde(default, rename = "terminalOnly")]
        terminal_only: bool,
        #[serde(default, rename = "terminalDraft")]
        terminal_draft: Option<String>,
        session: Option<String>,
        #[serde(default)]
        images: Vec<String>,
        text: String,
    },
    QueueEdit {
        id: String,
        text: String,
    },
    QueueMove {
        id: String,
        #[serde(rename = "beforeId")]
        before_id: Option<String>,
    },
    QueueRemove {
        id: String,
    },
    QueueResume,
    Stop {
        session: Option<String>,
        #[serde(rename = "turnId")]
        turn_id: Option<String>,
    },
    Answer {
        id: String,
        verdict: Verdict,
    },
    Menu {
        kind: Menu,
    },
    Pick {
        kind: Menu,
        id: String,
    },
    GitStatus,
    GitPullRequests {
        state: pull_requests::State,
    },
    GitDiff {
        #[serde(default)]
        path: Option<String>,
    },
    GitBranch {
        name: String,
    },
    GitCommit {
        message: String,
        paths: Vec<String>,
        #[serde(default)]
        push: bool,
    },
    WorktreeList {
        #[serde(default)]
        workspace: Option<String>,
    },
    WorktreeCreate {
        #[serde(default)]
        workspace: Option<String>,
        #[serde(default)]
        branch: Option<String>,
        #[serde(default)]
        path: Option<String>,
    },
    WorktreeRemove {
        #[serde(default)]
        path: Option<String>,
        #[serde(default)]
        force: bool,
    },
    Fork {
        #[serde(default)]
        session: Option<String>,
        #[serde(default)]
        turn: Option<usize>,
    },
    SideChat {
        #[serde(default)]
        session: Option<String>,
        question: String,
        #[serde(default)]
        selection: Option<String>,
    },
    TerminalReplay {
        #[serde(default)]
        session: Option<String>,
    },
    Comments {
        thread: String,
        revision: u64,
        notes: Option<Vec<Value>>,
    },
    CheckpointList,
    CheckpointDiff {
        id: String,
    },
    CheckpointRevert {
        id: String,
        #[serde(default = "default_revert_before")]
        target: RevertTarget,
    },
    Handoff {
        target_agent: String,
        #[serde(default)]
        note: Option<String>,
        #[serde(default)]
        execute: bool,
    },
}

fn default_revert_before() -> RevertTarget {
    RevertTarget::Before
}

fn agent_display_name(agent: AgentKind) -> &'static str {
    match agent {
        AgentKind::ClaudeCode => "Claude Code",
        AgentKind::Codex => "Codex",
        AgentKind::Antigravity => "Antigravity",
        AgentKind::Opencode => "OpenCode",
    }
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Menu {
    Mode,
    Model,
    Context,
    Effort,
}

/// Cursor's modes this server has prompts for.
const MODES: [(&str, pb::AgentMode); 5] = [
    ("agent", pb::AgentMode::Agent),
    ("plan", pb::AgentMode::Plan),
    ("ask", pb::AgentMode::Ask),
    ("debug", pb::AgentMode::Debug),
    ("multitask", pb::AgentMode::Multitask),
];

/// Why a command was not carried out, as a code the phone has words for.
enum Refusal {
    InterruptUnavailable,
    CheckpointBusy,
    CheckpointUnsupported,
    Image(ImageError),
    QueueFull,
    InvalidProject,
    Offline,
    /// Answered elsewhere, or no longer asked.
    Gone,
    NoModel,
    /// Of an SSH host, which Cursor keeps from remote control.
    ReadOnly,
    Failed(Error),
}

impl From<Error> for Refusal {
    fn from(error: Error) -> Self {
        Self::Failed(error)
    }
}

impl Refusal {
    fn code(&self) -> &'static str {
        match self {
            Self::InterruptUnavailable => "interrupt_unavailable",
            Self::CheckpointBusy => "checkpoint_busy",
            Self::CheckpointUnsupported => "checkpoint_unsupported",
            Self::InvalidProject => "invalid_project",
            Self::Offline => "offline",
            Self::Image(ImageError::Invalid) => "image_invalid",
            Self::Image(ImageError::Busy) => "image_busy",
            Self::Image(ImageError::TooLarge) => "image_too_large",
            Self::Image(ImageError::Unsupported) => "image_unsupported",
            Self::QueueFull => "queue_full",
            Self::Gone => "gone",
            Self::NoModel => "no_model",
            Self::ReadOnly => "read_only",
            Self::Failed(_) => "failed",
        }
    }
}

type Events = Pin<Box<dyn Stream<Item = Result<pb::AgentHostSessionEvent>> + Send>>;

/// The conversation on the phone's screen.
struct Chat {
    uploads: Uploads,
    place: Place,
    agent: Option<AgentKind>,
    agent_session: Option<SharedSession>,
    agent_notify: Option<watch::Receiver<u64>>,
    agent_mode: Option<String>,
    agent_model: Option<Model>,
    agent_effort: Option<String>,
    draft_worktree: bool,
    draft_branch: Option<String>,
    checkpoint_rev: Arc<AtomicU64>,
    transcript: Transcript,
    events: Option<Events>,
    /// Nothing has been heard yet: a saved state now is the conversation so far.
    fresh: bool,
    mode: Option<pb::AgentMode>,
    model: Option<String>,
    context: Option<String>,
    effort: Option<String>,
    /// The model as the phone shows it, and what is set of it.
    shown: Option<(Model, Value)>,
    /// What was last read of an SSH conversation.
    kept: Option<Kept>,
    sent: Option<(Vec<Row>, Value)>,
}

enum Place {
    Session(String),
    /// A conversation not begun, in this workspace.
    Draft(String),
}

fn request_model(
    agent: AgentKind,
    selected: &Model,
    known: Option<&[Model]>,
) -> Result<String, Refusal> {
    let Some(models) = known else {
        if agent == AgentKind::ClaudeCode && selected.provider.is_some() {
            return Err(Refusal::NoModel);
        }
        return Ok(selected.id.clone());
    };
    let chosen = models
        .iter()
        .find(|m| m.id == selected.id)
        .ok_or(Refusal::NoModel)?;
    Ok(if agent == AgentKind::ClaudeCode {
        chosen.name.clone()
    } else {
        chosen.id.clone()
    })
}

impl Chat {
    fn new(place: Place) -> Self {
        Self {
            place,
            uploads: Uploads::default(),
            agent: None,
            agent_session: None,
            agent_notify: None,
            agent_mode: None,
            agent_model: None,
            agent_effort: None,
            draft_worktree: false,
            draft_branch: None,
            checkpoint_rev: Arc::new(AtomicU64::new(0)),
            transcript: Transcript::default(),
            events: None,
            fresh: true,
            mode: None,
            model: None,
            context: None,
            effort: None,
            shown: None,
            kept: None,
            sent: None,
        }
    }

    fn for_agent(place: Place, agent: AgentKind) -> Self {
        let mut chat = Self::new(place);
        chat.agent = Some(agent);
        chat
    }

    fn session(&self) -> Option<&str> {
        match &self.place {
            Place::Session(id) => Some(id),
            Place::Draft(_) => None,
        }
    }

    fn selected_model(&self) -> Option<Model> {
        match &self.agent_session {
            Some(shared) => shared.lock().selected_model.clone(),
            None => self.agent_model.clone(),
        }
    }

    /// Takes in what was added to an SSH conversation.
    async fn read(&mut self, sessions: &Sessions) {
        let Some(session) = self.session() else {
            return;
        };
        match sessions.kept(session, self.kept.as_ref()).await {
            Ok(Some(mut kept)) => {
                self.events = None;
                self.fresh = false;
                self.transcript = std::mem::take(&mut kept.transcript);
                self.shown = kept.model.clone().map(|model| (model, Value::Null));
                self.kept = Some(kept);
            }
            Ok(None) => {}
            Err(error) => tracing::warn!(%error, "cannot read the SSH conversation"),
        }
    }

    fn mode(&self) -> pb::AgentMode {
        self.mode
            .or(self.transcript.mode())
            .unwrap_or(pb::AgentMode::Agent)
    }
}

struct CommandReply {
    result: Result<Value, Refusal>,
    session: Option<String>,
}

enum ReplySlot {
    Ready(CommandReply),
    Pending(oneshot::Receiver<CommandReply>),
}

struct PendingReply {
    slot: ReplySlot,
    unchanged: bool,
    verify_project_root: Option<String>,
}

struct FinishedReply {
    reply: CommandReply,
    unchanged: bool,
    verify_project_root: Option<String>,
}

struct Session<'a> {
    alerts: alerts::Alerts,
    grant: Grant,
    wire: &'a mut Wire,
    runtime: &'a Workspace,
    overview: watch::Receiver<Overview>,
    agent_overview: watch::Receiver<u64>,
    projects: watch::Receiver<BTreeSet<String>>,
    chat: Option<Chat>,
    pending_replies: VecDeque<PendingReply>,
    git_gate: Arc<AsyncMutex<()>>,
    session_stop: CancellationToken,
}

impl Drop for Session<'_> {
    fn drop(&mut self) {
        self.session_stop.cancel();
    }
}

impl<'a> Session<'a> {
    fn new(wire: &'a mut Wire, runtime: &'a Workspace, grant: Grant) -> Self {
        let session_stop = grant.session.child_token();
        Self {
            grant,
            wire,
            runtime,
            alerts: alerts::Alerts::default(),
            overview: runtime.overview.subscribe(),
            agent_overview: runtime.agents.subscribe_overview(),
            projects: runtime.projects.subscribe(),
            chat: None,
            pending_replies: VecDeque::new(),
            git_gate: Arc::new(AsyncMutex::new(())),
            session_stop,
        }
    }

    async fn run(mut self) -> Result<()> {
        let mut publish = tokio::time::interval(PUBLISH_INTERVAL);
        publish.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        let mut reattach = tokio::time::interval(REATTACH_INTERVAL);
        let mut ping = tokio::time::interval(PING_INTERVAL);
        self.list().await?;
        loop {
            let accept_wire = self.pending_replies.len() < MAX_PENDING_REPLIES;
            let has_pending = !self.pending_replies.is_empty();
            tokio::select! {
                message = self.wire.receive(), if accept_wire => match message {
                    Some(text) => self.handle(&text).await?,
                    None => return Ok(()),
                },
                finished = next_pending_reply(&mut self.pending_replies), if has_pending => {
                    self.finish_command_reply(finished).await?;
                }
                Ok(()) = self.overview.changed() => self.list().await?,
                Ok(()) = self.projects.changed() => self.list().await?,
                Ok(()) = self.agent_overview.changed() => self.list().await?,
                event = heard(&mut self.chat) => self.hear(event).await,
                _ = publish.tick() => self.publish().await?,
                _ = reattach.tick() => self.reattach().await,
                _ = ping.tick() => self.wire.ping().await?,
            }
        }
    }

    async fn finish_command_reply(&mut self, mut finished: FinishedReply) -> Result<()> {
        if let Some(root) = finished.verify_project_root {
            if finished.reply.result.is_ok()
                && (self.grant.is_cancelled()
                    || self.project_root().ok().as_deref() != Some(root.as_str()))
            {
                finished.reply.result = Err(Refusal::InvalidProject);
            }
        }
        let mut reply = match finished.reply.result {
            Ok(reply) => reply,
            Err(refusal) => {
                let mut payload = json!({"type": "refused", "code": refusal.code()});
                if let Refusal::Failed(error) = &refusal {
                    // CLI errors can echo the original image input.
                    tracing::warn!(code = refusal.code(), "phone command failed");
                    payload["message"] = json!(error.to_string());
                }
                payload
            }
        };
        reply["session"] = json!(finished.reply.session);
        self.wire.send(reply).await?;
        if finished.unchanged {
            return Ok(());
        }
        self.relabel().await?;
        self.publish().await
    }

    /// Runs slow git/checkpoint/project/menu commands off the hot `Session::run` loop while
    /// keeping `link.js`'s strict FIFO command reply ordering intact.
    fn try_spawn_background(
        &mut self,
        command: Command,
    ) -> std::result::Result<PendingReply, Command> {
        let session = self
            .chat
            .as_ref()
            .and_then(Chat::session)
            .map(ToOwned::to_owned);
        let read_only = self.is_read_only();
        let workspace = self.active_workspace();
        let (tx, rx) = oneshot::channel();

        let (unchanged, verify_project_root) = match command {
            Command::Comments {
                thread,
                revision,
                notes,
            } => {
                let denied = self.overview.borrow().is_ssh(&thread);
                tokio::spawn(async move {
                    let result = tokio::task::spawn_blocking(move || -> Result<Value, Refusal> {
                        if denied {
                            return Err(Refusal::ReadOnly);
                        }
                        let mut snapshot = comments::sync(
                            &crate::config::managed_data_dir()?.join("comments"),
                            &thread,
                            revision,
                            notes,
                        )?;
                        snapshot["type"] = json!("comments");
                        Ok(snapshot)
                    })
                    .await
                    .unwrap_or(Err(Refusal::Offline));
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::CheckpointList => {
                tokio::spawn(async move {
                    let result = if read_only {
                        Ok(json!({ "type": "checkpoints", "items": [] }))
                    } else if let (Some(session_id), Some(workspace)) = (&session, &workspace) {
                        let items =
                            checkpoint::list(std::path::Path::new(workspace), session_id).await;
                        Ok(json!({ "type": "checkpoints", "items": items }))
                    } else {
                        Ok(json!({ "type": "checkpoints", "items": [] }))
                    };
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::CheckpointDiff { id } => {
                tokio::spawn(async move {
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let session_id = session.as_deref().ok_or(Refusal::Gone)?;
                        let workspace = workspace.as_deref().ok_or(Refusal::Gone)?;
                        let diff =
                            checkpoint::diff_turn(std::path::Path::new(workspace), session_id, &id)
                                .await?;
                        Ok(json!({
                            "type": "checkpoint_diff",
                            "id": diff.id,
                            "diff": diff.diff,
                            "truncated": diff.truncated,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::CheckpointRevert { id, target }
                if self.chat.as_ref().is_some_and(|chat| chat.agent.is_none()) =>
            {
                let runtime = self.runtime.clone();
                let stop = self.session_stop.clone();
                let git_gate = self.git_gate.clone();
                let prompts = self
                    .chat
                    .as_ref()
                    .unwrap()
                    .transcript
                    .rows()
                    .iter()
                    .filter(|row| row.kind() == "human")
                    .map(|row| row.text().to_owned())
                    .collect::<Vec<_>>();
                tokio::spawn(async move {
                    let _guard = git_gate.lock().await;
                    let outcome = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        runtime
                            .revert_cursor(
                                session.as_deref().ok_or(Refusal::Gone)?,
                                workspace.as_deref().ok_or(Refusal::Gone)?,
                                &id,
                                target,
                                &prompts,
                                &stop,
                            )
                            .await
                    }
                    .await;
                    let reply = match outcome {
                        Ok((restored, prompt)) => CommandReply {
                            result: Ok(
                                json!({"type":"checkpoint_reverted", "id":id, "target":target, "prompt":prompt}),
                            ),
                            session: Some(restored),
                        },
                        Err(error) => CommandReply {
                            result: Err(error),
                            session,
                        },
                    };
                    let _ = tx.send(reply);
                });
                (true, None)
            }
            Command::CheckpointRevert { id, target } => {
                let agent_session = self.chat.as_ref().and_then(|c| c.agent_session.clone());
                let runtime = self.runtime.clone();
                let stop = self.session_stop.clone();
                let git_gate = Arc::clone(&self.git_gate);
                tokio::spawn(async move {
                    let _guard = git_gate.lock().await;
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let session_id = session.as_deref().ok_or(Refusal::Gone)?;
                        let shared = agent_session.ok_or(Refusal::Gone)?;
                        let _reservation =
                            queue::RevertGuard::acquire(runtime.queues.get(session_id)?)?;
                        if shared.lock().busy() || stop.is_cancelled() {
                            return Err(Refusal::CheckpointBusy);
                        }
                        let prompt = super::agents::rewind::restore(&shared, &id, target).await?;
                        Ok(json!({
                            "type": "checkpoint_reverted",
                            "id": id,
                            "prompt": prompt,
                            "target": target,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (false, None)
            }
            Command::GitStatus => {
                tokio::spawn(async move {
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let workspace = workspace.as_deref().ok_or(Refusal::Gone)?;
                        let status = git::status(std::path::Path::new(workspace)).await;
                        Ok(json!({ "type": "git_status", "status": status }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::GitDiff { path } => {
                tokio::spawn(async move {
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let workspace = workspace.as_deref().ok_or(Refusal::Gone)?;
                        let diff =
                            git::diff(std::path::Path::new(workspace), path.as_deref()).await?;
                        Ok(json!({
                            "type": "git_diff",
                            "path": diff.path,
                            "diff": diff.diff,
                            "truncated": diff.truncated,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::GitBranch { name } => {
                let git_gate = Arc::clone(&self.git_gate);
                tokio::spawn(async move {
                    let _guard = git_gate.lock().await;
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let workspace = workspace.as_deref().ok_or(Refusal::Gone)?;
                        git::create_branch(std::path::Path::new(workspace), &name).await?;
                        Ok(json!({"type":"done"}))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (false, None)
            }
            Command::GitPullRequests { state } => {
                let local = self.grant.desktop && !self.grant.is_cancelled() && !read_only;
                tokio::spawn(async move {
                    let result = match workspace.as_deref() {
                        Some(dir) if local => {
                            Ok(pull_requests::list(std::path::Path::new(dir), state).await)
                        }
                        _ => Err(Refusal::ReadOnly),
                    };
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::GitCommit {
                message,
                push,
                paths,
            } => {
                let git_gate = Arc::clone(&self.git_gate);
                tokio::spawn(async move {
                    let _guard = git_gate.lock().await;
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let workspace = workspace.as_deref().ok_or(Refusal::Gone)?;
                        let res =
                            git::commit(std::path::Path::new(workspace), &message, push, &paths)
                                .await?;
                        Ok(json!({
                            "type": "git_commit",
                            "hash": res.hash,
                            "summary": res.summary,
                            "pushed": res.pushed,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (false, None)
            }
            Command::WorktreeList {
                workspace: requested_ws,
            } => {
                let target_ws = self.resolve_worktree_workspace(requested_ws.as_deref());
                tokio::spawn(async move {
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let ws = target_ws?;
                        let listing = worktree::list(std::path::Path::new(&ws)).await?;
                        Ok(json!({
                            "type": "worktree_list",
                            "repoRoot": listing.repo_root,
                            "worktrees": listing.worktrees,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::WorktreeCreate {
                workspace: requested_ws,
                branch,
                path,
            } => {
                let git_gate = Arc::clone(&self.git_gate);
                let target_ws = self.resolve_worktree_workspace(requested_ws.as_deref());
                let projects = self.runtime.projects.clone();
                tokio::spawn(async move {
                    let _guard = git_gate.lock().await;
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let ws = target_ws?;
                        let info = worktree::create_at(
                            std::path::Path::new(&ws),
                            branch.as_deref(),
                            path.as_deref().map(std::path::Path::new),
                        )
                        .await?;
                        projects.send_if_modified(|known| known.insert(info.path.clone()));
                        Ok(json!({
                            "type": "worktree_created",
                            "path": info.path,
                            "branch": info.branch,
                            "repoRoot": info.repo_root,
                            "worktree": info,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::WorktreeRemove { path, force } => {
                let git_gate = Arc::clone(&self.git_gate);
                let projects = self.runtime.projects.clone();
                tokio::spawn(async move {
                    let _guard = git_gate.lock().await;
                    let result = async {
                        if read_only {
                            return Err(Refusal::ReadOnly);
                        }
                        let workspace = workspace.ok_or(Refusal::Gone)?;
                        let removed = worktree::remove_for_repo(
                            std::path::Path::new(&workspace),
                            path.as_deref().map(std::path::Path::new),
                            force,
                        )
                        .await?;
                        projects.send_if_modified(|known| known.remove(&removed));
                        Ok(json!({
                            "type": "worktree_removed",
                            "workspace": removed,
                            "path": removed,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply { result, session });
                });
                (false, None)
            }
            Command::SideChat {
                session: requested_session,
                question,
                selection,
            } => {
                let target_session = requested_session
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .or_else(|| session.clone());
                let (readonly_context, preferred_model) =
                    self.side_chat_context(target_session.as_deref());
                let side_chats = self.runtime.side_chats.clone();
                let store = self.runtime.store.clone();
                let stop = self.session_stop.clone();
                tokio::spawn(async move {
                    let reply_session = target_session.clone().or(session);
                    let result = async {
                        let sid = target_session.as_deref().ok_or(Refusal::Gone)?;
                        let turn = side_chat::ask(
                            &side_chats,
                            store.as_ref(),
                            sid,
                            &question,
                            selection.as_deref(),
                            readonly_context.as_deref(),
                            preferred_model.as_deref(),
                            stop,
                        )
                        .await
                        .map_err(|err| match err {
                            SideChatError::NoModel => Refusal::NoModel,
                            SideChatError::EmptyQuestion => Refusal::Failed(Error::Config(
                                "side-chat question cannot be empty".into(),
                            )),
                            SideChatError::Provider(error) => Refusal::Failed(error),
                        })?;
                        Ok(json!({
                            "type": "side_chat_reply",
                            "id": turn.id,
                            "question": turn.question,
                            "selection": turn.selection,
                            "answer": turn.answer,
                            "model": turn.model,
                            "createdAtMs": turn.created_at_ms,
                        }))
                    }
                    .await;
                    let _ = tx.send(CommandReply {
                        result,
                        session: reply_session,
                    });
                });
                (true, None)
            }
            Command::TerminalReplay {
                session: requested_session,
            } => {
                let target_session = requested_session
                    .map(|s| s.trim().to_owned())
                    .filter(|s| !s.is_empty())
                    .or_else(|| session.clone());
                let terminals = self.runtime.terminals.clone();
                tokio::spawn(async move {
                    let reply_session = target_session.clone().or(session);
                    let result = match target_session.as_deref() {
                        Some(sid) => {
                            let replay = terminals.replay(sid);
                            Ok(json!({
                                "type": "terminal_replay",
                                "output": replay.output,
                                "totalBytes": replay.total_bytes,
                                "truncated": replay.truncated,
                            }))
                        }
                        None => Err(Refusal::Gone),
                    };
                    let _ = tx.send(CommandReply {
                        result,
                        session: reply_session,
                    });
                });
                (true, None)
            }
            Command::ListDirectories { path, after } => {
                let stop = self.session_stop.clone();
                tokio::spawn(async move {
                    let result = directories::list(path, after, stop)
                        .await
                        .ok_or(Refusal::InvalidProject);
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::ProjectFiles { query, directory } => match self.project_root() {
                Ok(root) => {
                    let stop = self.session_stop.clone();
                    let root_clone = root.clone();
                    tokio::spawn(async move {
                        let result = project_files::answer(
                            root_clone,
                            directory.map_or(Operation::Search(query), Operation::Children),
                            stop,
                        )
                        .await
                        .ok_or(Refusal::InvalidProject);
                        let _ = tx.send(CommandReply { result, session });
                    });
                    (true, Some(root))
                }
                Err(err) => {
                    return Ok(PendingReply {
                        slot: ReplySlot::Ready(CommandReply {
                            result: Err(err),
                            session,
                        }),
                        unchanged: true,
                        verify_project_root: None,
                    });
                }
            },
            Command::ProjectPreview { path } => match self.project_root() {
                Ok(root) => {
                    let stop = self.session_stop.clone();
                    let root_clone = root.clone();
                    tokio::spawn(async move {
                        let result =
                            project_files::answer(root_clone, Operation::Preview(path), stop)
                                .await
                                .ok_or(Refusal::InvalidProject);
                        let _ = tx.send(CommandReply { result, session });
                    });
                    (true, Some(root))
                }
                Err(err) => {
                    return Ok(PendingReply {
                        slot: ReplySlot::Ready(CommandReply {
                            result: Err(err),
                            session,
                        }),
                        unchanged: true,
                        verify_project_root: None,
                    });
                }
            },
            Command::TerminalScreen {
                session: requested,
                include_output,
            } => {
                let agent = self.chat.as_ref().and_then(|c| c.agent);
                let source = self
                    .chat
                    .as_ref()
                    .and_then(|chat| chat.agent_session.clone());
                let enabled = self.grant.desktop
                    && !read_only
                    && !self.grant.is_cancelled()
                    && session.as_deref() == Some(&requested)
                    && source.as_ref().is_some_and(|state| !state.lock().rewound());
                let grant = self.grant.clone();
                tokio::spawn(async move {
                    let screen = match AgentKind::parse_session_id(&requested) {
                        Some((kind, id)) if enabled && Some(kind) == agent => tokio::time::timeout(
                            std::time::Duration::from_secs(3),
                            super::agents::terminal::screen(kind, id),
                        )
                        .await
                        .ok()
                        .flatten(),
                        _ => None,
                    };
                    let result = if grant.is_cancelled() {
                        Err(Refusal::Gone)
                    } else {
                        Ok(match screen {
                            Some((frame, images)) => {
                                json!({"type":"done","screen":frame,"draftImages":images})
                            }
                            None if enabled
                                && include_output
                                && agent == Some(AgentKind::Codex) =>
                            {
                                let output = source.and_then(|shared| {
                                    super::agents::terminal::session_output(&shared, &requested)
                                });
                                // History is never a TUI draft, even if a line resembles its prompt.
                                json!({"type":"done","screen":null,"sessionOutput":output})
                            }
                            None => json!({"type":"done","screen":null}),
                        })
                    };
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            Command::SlashCommands => {
                let agent = self.chat.as_ref().and_then(|c| c.agent);
                let enabled = self.grant.desktop
                    && !read_only
                    && self
                        .chat
                        .as_ref()
                        .and_then(|c| c.agent_session.as_ref())
                        .is_some_and(|state| !state.lock().rewound());
                tokio::spawn(async move {
                    let mut items = Vec::new();
                    if let Some((kind, id)) = session
                        .as_deref()
                        .and_then(AgentKind::parse_session_id)
                        .filter(|(k, _)| enabled && Some(*k) == agent)
                    {
                        if matches!(
                            tokio::time::timeout(
                                std::time::Duration::from_secs(2),
                                super::agents::terminal::resolve(kind, id)
                            )
                            .await,
                            Ok(Ok(Some(_)))
                        ) {
                            items = tokio::task::spawn_blocking(move || {
                                super::agents::terminal::commands(
                                    kind,
                                    workspace.as_deref().map(std::path::Path::new),
                                    dirs::home_dir().as_deref(),
                                )
                                .into_iter()
                                .map(|id| json!({"id":id}))
                                .collect()
                            })
                            .await
                            .unwrap_or_default();
                        }
                    }
                    let _ = tx.send(CommandReply {
                        result: Ok(json!({"type":"menu","items":items})),
                        session,
                    });
                });
                (true, None)
            }
            Command::Menu { kind } => {
                let agent = self.chat.as_ref().and_then(|c| c.agent);
                let selected = self.chat.as_ref().and_then(Chat::selected_model);
                let draft_workspace = if matches!(kind, Menu::Model) {
                    match self.opencode_draft_root() {
                        Ok(root) => root,
                        Err(err) => {
                            return Ok(PendingReply {
                                slot: ReplySlot::Ready(CommandReply {
                                    result: Err(err),
                                    session,
                                }),
                                unchanged: true,
                                verify_project_root: None,
                            })
                        }
                    }
                } else {
                    None
                };
                let agents = self.runtime.agents.clone();
                let models = self.runtime.models.clone();
                tokio::spawn(async move {
                    let result = match agent {
                        Some(agent) => match kind {
                            Menu::Mode => Ok(json!({
                                "type": "menu",
                                "items": agents.menu_items(agent, session.as_deref(), "mode")
                            })),
                            Menu::Effort => Ok(json!({
                                "type": "menu",
                                "items": agents
                                    .effort_choices(agent, session.as_deref(), selected.as_ref())
                                    .await
                            })),
                            Menu::Model => agents
                                .model_choices(
                                    &models,
                                    agent,
                                    session.as_deref(),
                                    draft_workspace.as_deref(),
                                )
                                .await
                                .map(|items| json!({"type": "menu", "items": items}))
                                .map_err(Refusal::from),
                            Menu::Context => Err(Refusal::Gone),
                        },
                        None => match kind {
                            Menu::Mode => Ok(json!({
                                "type": "menu",
                                "items": MODES.map(|(id, _)| json!({"id": id}))
                            })),
                            Menu::Model => models
                                .list()
                                .await
                                .map(|items| json!({"type": "menu", "items": items}))
                                .map_err(Refusal::from),
                            Menu::Context | Menu::Effort => Err(Refusal::Gone),
                        },
                    };
                    let _ = tx.send(CommandReply { result, session });
                });
                (true, None)
            }
            other => return Err(other),
        };
        Ok(PendingReply {
            slot: ReplySlot::Pending(rx),
            unchanged,
            verify_project_root,
        })
    }

    async fn handle(&mut self, text: &str) -> Result<()> {
        if self.grant.is_cancelled() {
            return Ok(());
        }
        match serde_json::from_str(text)? {
            Request::Find { session, query } => {
                let keys = self
                    .chat
                    .as_ref()
                    .filter(|chat| chat.session() == Some(session.as_str()))
                    .map(|chat| match &chat.agent_session {
                        Some(shared) => shared.lock().transcript.find(&query),
                        None => chat.transcript.find(&query),
                    })
                    .unwrap_or_default();
                self.wire
                    .send(json!({"type":"found","session":session,"query":query,"keys":keys}))
                    .await
            }
            Request::Overview => self.list().await,
            Request::Ping { ts } => self.wire.send(json!({"type": "pong", "ts": ts})).await,
            Request::Attach(id) => {
                if let Some((agent, _)) = AgentKind::parse_session_id(&id) {
                    let mut chat = Chat::for_agent(Place::Session(id.clone()), agent);
                    match self.runtime.agents.attach(&id).await {
                        Ok(shared) => {
                            let notify = shared.lock().notify.subscribe();
                            chat.agent_session = Some(shared);
                            chat.agent_notify = Some(notify);
                        }
                        Err(error) => chat.transcript.finish_turn(Some(error.to_string())),
                    }
                    self.chat = Some(chat);
                    self.publish().await
                } else {
                    self.chat = Some(Chat::new(Place::Session(id)));
                    self.reattach().await;
                    self.relabel().await
                }
            }
            Request::Draft(target) => {
                let (workspace, agent, draft_worktree, draft_branch) = match target {
                    DraftTarget::Workspace(workspace) => (workspace, None, false, None),
                    DraftTarget::Agent {
                        workspace,
                        agent,
                        worktree,
                        branch,
                    } => (workspace, agent, worktree, branch),
                };
                let mut chat = match agent {
                    Some(kind) => {
                        self.runtime.agents.prepare_efforts(kind).await;
                        let mut draft = Chat::for_agent(Place::Draft(workspace), kind);
                        draft.agent_model = self
                            .runtime
                            .models
                            .agent_models(kind)
                            .await?
                            .and_then(|models| models.into_iter().next());
                        draft
                    }
                    None => Chat::new(Place::Draft(workspace)),
                };
                chat.draft_worktree = draft_worktree;
                chat.draft_branch = draft_branch;
                self.chat = Some(chat);
                self.relabel().await?;
                self.publish().await
            }
            Request::Fork { session, turn } => {
                let session = (!session.trim().is_empty()).then_some(session);
                self.dispatch_command(Command::Fork { session, turn }).await
            }
            Request::SideChat {
                session,
                question,
                selection,
            } => {
                let session = (!session.trim().is_empty()).then_some(session);
                self.dispatch_command(Command::SideChat {
                    session,
                    question,
                    selection,
                })
                .await
            }
            Request::Command(command) => self.dispatch_command(command).await,
        }
    }

    async fn dispatch_command(&mut self, command: Command) -> Result<()> {
        match self.try_spawn_background(command) {
            Ok(pending) => {
                self.pending_replies.push_back(pending);
                Ok(())
            }
            Err(command) => {
                let unchanged = matches!(
                    command,
                    Command::ImageChunk(_)
                        | Command::ImagePreview { .. }
                        | Command::ImageCancel { .. }
                );
                let result = self.carry_out(command).await;
                // A draft that became a session, even if its first message then failed.
                let session = self
                    .chat
                    .as_ref()
                    .and_then(Chat::session)
                    .map(ToOwned::to_owned);
                let reply = CommandReply { result, session };
                if self.pending_replies.is_empty() {
                    self.finish_command_reply(FinishedReply {
                        reply,
                        unchanged,
                        verify_project_root: None,
                    })
                    .await
                } else {
                    self.pending_replies.push_back(PendingReply {
                        slot: ReplySlot::Ready(reply),
                        unchanged,
                        verify_project_root: None,
                    });
                    if !unchanged {
                        self.relabel().await?;
                    }
                    Ok(())
                }
            }
        }
    }

    fn resolve_worktree_workspace(&self, requested: Option<&str>) -> Result<String, Refusal> {
        let Some(candidate) = requested.map(str::trim).filter(|s| !s.is_empty()) else {
            return self.active_workspace().ok_or(Refusal::Gone);
        };
        let active = self.active_workspace();
        let known = active.as_deref() == Some(candidate)
            || self.projects.borrow().contains(candidate)
            || self
                .overview
                .borrow()
                .workspaces()
                .iter()
                .any(|ws| ws == candidate)
            || self
                .runtime
                .agents
                .summaries()
                .iter()
                .any(|summary| summary.workspace == candidate);
        known
            .then(|| candidate.to_owned())
            .ok_or(Refusal::InvalidProject)
    }

    fn side_chat_context(&self, target_session: Option<&str>) -> (Option<String>, Option<String>) {
        if let Some(chat) = &self.chat {
            let matches_active = target_session.is_none() || chat.session() == target_session;
            if matches_active {
                if let Some(shared) = &chat.agent_session {
                    let guard = shared.lock();
                    let context = side_chat::summarize_readonly_context(guard.visible_rows());
                    let model = guard.selected_model.as_ref().map(|m| m.id.clone());
                    return (context, model);
                }
                let context = side_chat::summarize_readonly_context(chat.transcript.rows());
                let model = chat
                    .model
                    .clone()
                    .or_else(|| chat.shown.as_ref().map(|(m, _)| m.id.clone()));
                return (context, model);
            }
        }
        if let Some(sid) = target_session {
            if let Some(shared) = self.runtime.agents.get_session(sid) {
                let guard = shared.lock();
                let context = side_chat::summarize_readonly_context(guard.visible_rows());
                let model = guard.selected_model.as_ref().map(|m| m.id.clone());
                return (context, model);
            }
        }
        (None, None)
    }

    fn active_workspace(&self) -> Option<String> {
        let chat = self.chat.as_ref()?;
        if let Some(shared) = &chat.agent_session {
            let ws = shared.lock().workspace.clone();
            if !ws.is_empty() {
                return Some(ws);
            }
        }
        match &chat.place {
            Place::Draft(workspace) => Some(workspace.clone()),
            Place::Session(id) => self.overview.borrow().workspace_of(id),
        }
    }

    fn register_project(&self, path: String) -> Value {
        // An empty project has no agent session yet. Keep it across socket reconnects
        // without expanding the absolute-path HTTP preview scope.
        self.runtime
            .projects
            .send_if_modified(|projects| projects.insert(path.clone()));
        json!({"type":"done","workspace":path})
    }

    fn opencode_draft_root(&self) -> Result<Option<String>, Refusal> {
        // OpenCode reads project configuration even for a model listing.
        if self
            .chat
            .as_ref()
            .is_some_and(|chat| chat.agent == Some(AgentKind::Opencode) && chat.session().is_none())
        {
            return self.project_root().map(Some);
        }
        Ok(None)
    }

    fn project_root(&self) -> Result<String, Refusal> {
        if self.is_read_only() {
            return Err(Refusal::ReadOnly);
        }
        let workspace = self.active_workspace().ok_or(Refusal::InvalidProject)?;
        // A draft alone is a client-supplied string. The root must also appear in
        // the local project list, excluding the server process's default cwd.
        let known = self.projects.borrow().contains(&workspace)
            || self.overview.borrow().workspaces().contains(&workspace)
            || self
                .runtime
                .agents
                .summaries()
                .iter()
                .any(|summary| summary.workspace == workspace);
        known.then_some(workspace).ok_or(Refusal::InvalidProject)
    }

    async fn carry_out(&mut self, command: Command) -> Result<Value, Refusal> {
        match command {
            Command::ImagePreview { id } => {
                let chat = self.chat.as_ref().ok_or(Refusal::Gone)?;
                let bytes = match &chat.agent_session {
                    Some(shared) => shared.lock().transcript.preview(&id),
                    None => chat.transcript.preview(&id),
                }
                .ok_or(Refusal::Image(ImageError::Invalid))?;
                let data = super::images::preview(bytes)
                    .await
                    .map_err(Refusal::Image)?;
                Ok(json!({"type":"image_preview","bodyBase64":data}))
            }
            Command::ImageChunk(chunk) => {
                if self.is_read_only() {
                    return Err(Refusal::ReadOnly);
                }
                let chat = self.chat.as_mut().ok_or(Refusal::Gone)?;
                chat.uploads.append(chunk).await.map_err(Refusal::Image)?;
                Ok(json!({"type":"done"}))
            }
            Command::ImageCancel { id } => {
                self.chat
                    .as_mut()
                    .ok_or(Refusal::Gone)?
                    .uploads
                    .cancel(&id)
                    .map_err(Refusal::Image)?;
                Ok(json!({"type":"done"}))
            }
            Command::AddProject { path } => {
                let folder = std::path::Path::new(&path);
                if !folder.is_absolute()
                    || !tokio::fs::metadata(folder).await.is_ok_and(|m| m.is_dir())
                {
                    return Err(Refusal::InvalidProject);
                }
                Ok(self.register_project(path))
            }
            Command::StartScratch => {
                let root = dirs::data_local_dir().ok_or(Refusal::InvalidProject)?;
                let path = root
                    .join("cursor-byok")
                    .join("scratch")
                    .join(uuid::Uuid::new_v4().to_string());
                tokio::fs::create_dir_all(&path)
                    .await
                    .map_err(|_| Refusal::InvalidProject)?;
                Ok(self.register_project(path.to_string_lossy().into_owned()))
            }
            Command::Handoff {
                target_agent,
                note,
                execute,
            } => {
                self.carry_out_handoff(&target_agent, note.as_deref(), execute)
                    .await
            }
            Command::Fork { session, turn } => self.carry_out_fork(session, turn).await,
            Command::ListDirectories { .. }
            | Command::ProjectFiles { .. }
            | Command::ProjectPreview { .. }
            | Command::GitStatus
            | Command::GitDiff { .. }
            | Command::GitBranch { .. }
            | Command::GitPullRequests { .. }
            | Command::GitCommit { .. }
            | Command::WorktreeList { .. }
            | Command::WorktreeCreate { .. }
            | Command::WorktreeRemove { .. }
            | Command::SideChat { .. }
            | Command::TerminalReplay { .. }
            | Command::TerminalScreen { .. }
            | Command::SlashCommands
            | Command::Comments { .. }
            | Command::CheckpointList
            | Command::CheckpointDiff { .. }
            | Command::CheckpointRevert { .. }
            | Command::Menu { .. } => unreachable!("dispatched via try_spawn_background"),
            command => self.carry_out_session(command).await,
        }
    }

    async fn carry_out_session(&mut self, command: Command) -> Result<Value, Refusal> {
        if matches!(
            command,
            Command::QueueEdit { .. }
                | Command::QueueMove { .. }
                | Command::QueueRemove { .. }
                | Command::QueueResume
                | Command::Stop { .. }
        ) {
            if self.is_read_only() {
                return Err(Refusal::ReadOnly);
            }
            let workspace = self.active_workspace();
            let chat = self.chat.as_mut().ok_or(Refusal::Gone)?;
            let id = chat.session().ok_or(Refusal::Gone)?.to_owned();
            let queue = self.runtime.queues.get(&id)?;
            if let Command::Stop { session, turn_id } = command {
                if session.as_ref().is_some_and(|wanted| wanted != &id) {
                    return Err(Refusal::Gone);
                }
                if let (Some((AgentKind::Codex, raw_id)), Some(shared)) = (
                    AgentKind::parse_session_id(&id),
                    chat.agent_session
                        .as_ref()
                        .filter(|s| s.lock().external_codex_running()),
                ) {
                    if !self.grant.desktop || self.grant.is_cancelled() {
                        return Err(Refusal::ReadOnly);
                    }
                    let turn = turn_id
                        .as_deref()
                        .filter(|turn| !turn.is_empty())
                        .ok_or(Refusal::InterruptUnavailable)?;
                    if session.is_none() || shared.lock().transcript.running() != Some(turn) {
                        return Err(Refusal::Gone);
                    }
                    tokio::select! {
                        biased;
                        _ = self.grant.session.cancelled() => return Err(Refusal::ReadOnly),
                        result = super::agents::terminal::interrupt_codex(raw_id, turn, shared) => {
                            result.map_err(|_| Refusal::InterruptUnavailable)?;
                        }
                    }
                    queue.lock().pause();
                    return Ok(json!({"type":"done"}));
                }
                // A stale click must not stop a new local turn after the original writer exits.
                if turn_id.is_some() {
                    return Err(Refusal::Gone);
                }
                let turn = {
                    let mut q = queue.lock();
                    q.pause();
                    q.running()
                        .map(str::to_owned)
                        .or_else(|| chat.transcript.running().map(str::to_owned))
                };
                if chat.agent.is_some() {
                    self.runtime.agents.stop(&id).await?;
                } else {
                    let turn = turn.ok_or(Refusal::Gone)?;
                    self.runtime.sessions.stop(&id, &turn).await?;
                }
            } else {
                let resume = matches!(command, Command::QueueResume);
                queue.lock().change(command, &self.grant)?;
                if resume {
                    queue::resume(
                        &queue,
                        self.runtime,
                        &id,
                        chat.agent_session.as_ref(),
                        workspace,
                    )
                    .await?;
                }
            }
            return Ok(json!({"type":"done"}));
        }
        if let Some(agent) = self.chat.as_ref().and_then(|c| c.agent) {
            let sending = matches!(command, Command::Send { .. });
            let reply = self.carry_out_agent(agent, command).await?;
            if sending {
                if let Some(chat) = self.chat.as_mut() {
                    chat.uploads = Uploads::default();
                }
            }
            return Ok(reply);
        }
        if let Command::Menu { kind } = command {
            let items = match kind {
                Menu::Mode => json!(MODES.map(|(id, _)| json!({"id": id}))),
                Menu::Model => json!(self.runtime.models.list().await?),
                // These come with the conversation, for its model.
                Menu::Context | Menu::Effort => return Err(Refusal::Gone),
            };
            return Ok(json!({"type": "menu", "items": items}));
        }
        if self.is_read_only() {
            // SSH history has no local event stream to drive the queue. Cursor alone
            // can accept a continuation for the original remote composer.
            let Command::Send { text, images, .. } = command else {
                return Err(Refusal::ReadOnly);
            };
            if text.trim().is_empty() || !images.is_empty() {
                return Err(Refusal::ReadOnly);
            }
            let chat = self.chat.as_ref().ok_or(Refusal::Gone)?;
            let session = chat.session().ok_or(Refusal::Gone)?.to_owned();
            let mode = chat.mode();
            let kept = chat.kept.as_ref().ok_or(Refusal::Gone)?;
            let model = match &kept.model {
                Some(model) => pb::RequestedModel {
                    model_id: model.id.clone(),
                    ..Default::default()
                },
                None => self.chosen().await?.ok_or(Refusal::NoModel)?,
            };
            if !self.overview.borrow().can_send_ssh_text(&session) {
                return Err(Refusal::ReadOnly);
            }
            // The session can disappear between WatchSessions and SendMessage.
            match self
                .runtime
                .sessions
                .send(&session, text, mode, model, &[])
                .await
            {
                Err(Error::RemoteNotFound(_)) => return Err(Refusal::ReadOnly),
                Err(error) => return Err(error.into()),
                Ok(_) => {}
            }
            return Ok(json!({"type":"done","session":session}));
        }
        let chat = self.chat.as_mut().ok_or(Refusal::Offline)?;
        let sessions = &self.runtime.sessions;
        match command {
            Command::Send { text, images, .. } => {
                let images = chat.uploads.resolve(&images).map_err(Refusal::Image)?;
                let queued = self.say(text, images).await?;
                if let Some(chat) = &mut self.chat {
                    chat.uploads = Uploads::default();
                }
                if queued {
                    return Ok(json!({"type":"done","queued":true}));
                }
            }
            Command::Answer { id, verdict } => {
                let session = chat.session().ok_or(Refusal::Gone)?;
                let asked = chat.transcript.pending(&id).ok_or(Refusal::Gone)?;
                let always = matches!(verdict, Verdict::Always)
                    .then(|| approval_kind(asked))
                    .flatten();
                if !sessions.respond(session, asked, verdict).await? {
                    return Err(Refusal::Gone);
                }
                if let Some(kind) = always {
                    sessions.always_allow(session, kind, self.grant.session.clone());
                }
            }
            Command::Pick {
                kind: Menu::Mode,
                id,
            } => {
                let mode = MODES.iter().find(|(known, _)| *known == id);
                chat.mode = Some(mode.ok_or(Refusal::Gone)?.1);
            }
            Command::Pick {
                kind: Menu::Model,
                id,
            } => {
                if self.runtime.models.find(&id).await?.is_none() {
                    return Err(Refusal::NoModel);
                }
                if chat.model.as_ref() != Some(&id) {
                    // Another model may not have what was set.
                    (chat.context, chat.effort) = (None, None);
                }
                chat.model = Some(id);
            }
            Command::Pick {
                kind: kind @ (Menu::Context | Menu::Effort),
                id,
            } => {
                let (model, _) = chat.shown.as_ref().ok_or(Refusal::NoModel)?;
                let (setting, set) = match kind {
                    Menu::Context => (&model.context, &mut chat.context),
                    _ => (&model.effort, &mut chat.effort),
                };
                if !setting.has(&id) {
                    return Err(Refusal::Gone);
                }
                *set = Some(id);
            }
            Command::Menu { .. }
            | Command::GitStatus
            | Command::GitDiff { .. }
            | Command::GitBranch { .. }
            | Command::GitPullRequests { .. }
            | Command::GitCommit { .. }
            | Command::WorktreeList { .. }
            | Command::WorktreeCreate { .. }
            | Command::WorktreeRemove { .. }
            | Command::Fork { .. }
            | Command::SideChat { .. }
            | Command::TerminalReplay { .. }
            | Command::TerminalScreen { .. }
            | Command::SlashCommands
            | Command::Comments { .. }
            | Command::CheckpointList
            | Command::CheckpointDiff { .. }
            | Command::CheckpointRevert { .. }
            | Command::StartScratch
            | Command::AddProject { .. }
            | Command::ListDirectories { .. }
            | Command::ProjectFiles { .. }
            | Command::ProjectPreview { .. }
            | Command::QueueEdit { .. }
            | Command::QueueMove { .. }
            | Command::QueueRemove { .. }
            | Command::QueueResume
            | Command::Stop { .. }
            | Command::ImageChunk(_)
            | Command::ImagePreview { .. }
            | Command::ImageCancel { .. }
            | Command::Handoff { .. } => unreachable!("handled above"),
        }
        Ok(json!({"type": "done"}))
    }

    async fn carry_out_agent(
        &mut self,
        agent: AgentKind,
        command: Command,
    ) -> Result<Value, Refusal> {
        let desktop = self.grant.desktop && !self.grant.is_cancelled() && !self.is_read_only();
        let draft_workspace = match &command {
            Command::Menu { kind: Menu::Model }
            | Command::Pick {
                kind: Menu::Model, ..
            }
            | Command::Send { .. } => self.opencode_draft_root()?,
            _ => None,
        };
        let chat = self.chat.as_mut().ok_or(Refusal::Offline)?;
        match command {
            Command::Menu { kind } => {
                let agents = &self.runtime.agents;
                let items = match kind {
                    Menu::Mode => agents.menu_items(agent, chat.session(), "mode"),
                    Menu::Effort => {
                        agents
                            .effort_choices(agent, chat.session(), chat.selected_model().as_ref())
                            .await
                    }
                    Menu::Model => {
                        let items = agents
                            .model_choices(
                                &self.runtime.models,
                                agent,
                                chat.session(),
                                draft_workspace.as_deref(),
                            )
                            .await?;
                        return Ok(json!({"type":"menu", "items":items}));
                    }
                    Menu::Context => return Err(Refusal::Gone),
                };
                return Ok(json!({ "type": "menu", "items": items }));
            }
            Command::Send {
                terminal_only,
                terminal_draft,
                text,
                images,
                session,
            } => {
                let images = chat.uploads.resolve(&images).map_err(Refusal::Image)?;
                if images.is_empty() && text.trim().is_empty() {
                    return Err(Refusal::Gone);
                }
                if session.is_some() && session.as_deref() != chat.session() {
                    return Err(Refusal::Gone);
                }
                if desktop
                    && chat
                        .agent_session
                        .as_ref()
                        .is_some_and(|state| !state.lock().rewound())
                {
                    if let Some((kind, id)) = chat.session().and_then(AgentKind::parse_session_id) {
                        if kind == agent
                            && super::agents::terminal::send(
                                kind,
                                id,
                                &text,
                                &images,
                                terminal_draft.as_deref(),
                            )
                            .await?
                        {
                            return Ok(
                                json!({"type":"done","session":chat.session(),"terminal":true}),
                            );
                        }
                    }
                }
                if terminal_only || terminal_draft.is_some() {
                    return Err(
                        Error::Provider("cmux no unique terminal for command".into()).into(),
                    );
                }
                // A second tab can change the model while configuration is read from disk.
                let (selected, mode, effort) = if let Some(shared) = &chat.agent_session {
                    let session = shared.lock();
                    (
                        session.selected_model.clone(),
                        session.mode.clone(),
                        session.effort.clone(),
                    )
                } else {
                    (
                        chat.agent_model.clone(),
                        chat.agent_mode.clone(),
                        chat.agent_effort.clone(),
                    )
                };
                if selected.as_ref().is_some_and(|m| {
                    m.native_effort && effort.as_ref().is_some_and(|id| !m.effort.has(id))
                }) {
                    return Err(Refusal::Gone);
                }
                let model = if let Some(item) = &selected {
                    let native_draft = agent == AgentKind::Antigravity && chat.session().is_none();
                    let known = if native_draft {
                        Some(self.runtime.models.antigravity_models().await?)
                    } else {
                        self.runtime.models.agent_models(agent).await?
                    };
                    let target = request_model(agent, item, known.as_deref())?;
                    if native_draft
                        && chat.agent_effort.as_ref().is_some_and(|id| {
                            !known
                                .iter()
                                .flatten()
                                .any(|m| m.id == item.id && m.effort.has(id))
                        })
                    {
                        return Err(Refusal::Gone);
                    }
                    Some(target)
                } else {
                    None
                };
                // Native CLI resume would put the discarded turns back into the model context.
                // Keep the original attachment intact until the new session accepts the prompt.
                let source = chat.agent_session.as_ref().filter(|s| s.lock().rewound());
                let _reservation = source
                    .map(|state| {
                        let id = state.lock().id.clone();
                        queue::RevertGuard::acquire(self.runtime.queues.get(&id)?)
                    })
                    .transpose()?;
                let branch = source.map(|state| Place::Draft(state.lock().workspace.clone()));
                let text = match source {
                    Some(state) => state.lock().continuation(&text),
                    None => text,
                };
                if text.len() > MAX_MESSAGE_BYTES {
                    return Err(Refusal::QueueFull);
                }
                match branch.as_ref().unwrap_or(&chat.place) {
                    Place::Draft(workspace) => {
                        let target_workspace = if chat.draft_worktree {
                            let info = worktree::create(
                                std::path::Path::new(workspace),
                                chat.draft_branch.as_deref(),
                            )
                            .await?;
                            info.path
                        } else {
                            workspace.clone()
                        };
                        let tree_baseline = checkpoint::capture_tree_baseline(
                            std::path::Path::new(&target_workspace),
                        )
                        .await
                        .ok()
                        .flatten();
                        let shared = self
                            .runtime
                            .agents
                            .create_and_send(
                                agent,
                                &target_workspace,
                                Prompt {
                                    text: &text,
                                    images: &images,
                                    grant: &self.grant.session,
                                },
                                model.as_deref(),
                                mode.as_deref(),
                                effort.as_deref(),
                            )
                            .await?;
                        let id = shared.lock().id.clone();
                        if let Some((root, tree)) = tree_baseline {
                            if let Ok(baseline) =
                                checkpoint::commit_baseline(&root, &tree, &id, &text).await
                            {
                                shared.lock().record_first_checkpoint(baseline);
                            }
                        }
                        let notify = shared.lock().notify.subscribe();
                        shared.lock().selected_model = selected;
                        chat.agent_model = None;
                        chat.place = Place::Session(id);
                        chat.agent_session = Some(shared);
                        chat.agent_notify = Some(notify);
                        chat.draft_worktree = false;
                        chat.draft_branch = None;
                        chat.sent = None;
                    }
                    Place::Session(id) => {
                        let shared = chat.agent_session.as_ref().ok_or(Refusal::Gone)?;
                        let workspace = shared.lock().workspace.clone();
                        let message = QueuedMessage::new(
                            text,
                            Settings::Agent {
                                images,
                                model: selected.map(Box::new),
                                mode,
                                effort,
                            },
                            self.grant.clone(),
                        );
                        let queue = self.runtime.queues.get(id)?;
                        if queue::submit(
                            &queue,
                            self.runtime,
                            id,
                            message,
                            Some(workspace),
                            Some(shared),
                        )
                        .await?
                        {
                            return Ok(json!({"type":"done","queued":true}));
                        }
                    }
                }
            }
            Command::Answer { id, verdict } => {
                let session = chat.session().ok_or(Refusal::Gone)?;
                if !self.runtime.agents.respond(session, &id, verdict) {
                    return Err(Refusal::Gone);
                }
            }
            Command::Pick {
                kind: Menu::Mode,
                id,
            } => {
                if !self
                    .runtime
                    .agents
                    .menu_items(agent, chat.session(), "mode")
                    .iter()
                    .any(|item| item["id"] == id)
                {
                    return Err(Refusal::Gone);
                }
                if let Some(shared) = &chat.agent_session {
                    let mut guard = shared.lock();
                    guard.mode = Some(id);
                    guard.bump();
                } else {
                    chat.agent_mode = Some(id);
                }
            }
            Command::Pick {
                kind: Menu::Model,
                id,
            } => {
                let item = self
                    .runtime
                    .agents
                    .model_choices(
                        &self.runtime.models,
                        agent,
                        chat.session(),
                        draft_workspace.as_deref(),
                    )
                    .await?
                    .into_iter()
                    .find(|model| model.id == id)
                    .ok_or(Refusal::NoModel)?;
                if let Some(shared) = &chat.agent_session {
                    let mut guard = shared.lock();
                    if agent == AgentKind::Codex && guard.selected_model.as_ref() != Some(&item) {
                        guard.effort = None;
                    }
                    guard.selected_model = Some(item);
                    guard.bump();
                } else {
                    if matches!(agent, AgentKind::Antigravity | AgentKind::Codex)
                        && chat.agent_model.as_ref() != Some(&item)
                    {
                        chat.agent_effort = None;
                    }
                    chat.agent_model = Some(item);
                }
            }
            Command::Pick {
                kind: Menu::Effort,
                id,
            } => {
                let selected = chat.selected_model();
                if !self
                    .runtime
                    .agents
                    .effort_choices(agent, chat.session(), selected.as_ref())
                    .await
                    .iter()
                    .any(|item| item["id"] == id)
                {
                    return Err(Refusal::Gone);
                }
                if let Some(shared) = &chat.agent_session {
                    let mut guard = shared.lock();
                    if guard.selected_model != selected {
                        return Err(Refusal::Gone);
                    }
                    guard.effort = Some(id);
                    guard.bump();
                } else {
                    chat.agent_effort = Some(id);
                }
            }
            Command::Pick {
                kind: Menu::Context,
                ..
            } => return Err(Refusal::Gone),
            Command::GitStatus
            | Command::GitDiff { .. }
            | Command::GitBranch { .. }
            | Command::GitPullRequests { .. }
            | Command::GitCommit { .. }
            | Command::WorktreeList { .. }
            | Command::WorktreeCreate { .. }
            | Command::WorktreeRemove { .. }
            | Command::Fork { .. }
            | Command::SideChat { .. }
            | Command::TerminalReplay { .. }
            | Command::TerminalScreen { .. }
            | Command::SlashCommands
            | Command::Comments { .. }
            | Command::CheckpointList
            | Command::CheckpointDiff { .. }
            | Command::CheckpointRevert { .. }
            | Command::StartScratch
            | Command::AddProject { .. }
            | Command::ListDirectories { .. }
            | Command::ProjectFiles { .. }
            | Command::ProjectPreview { .. }
            | Command::QueueEdit { .. }
            | Command::QueueMove { .. }
            | Command::QueueRemove { .. }
            | Command::QueueResume
            | Command::Stop { .. }
            | Command::ImageChunk(_)
            | Command::ImagePreview { .. }
            | Command::ImageCancel { .. }
            | Command::Handoff { .. } => unreachable!("handled above"),
        }
        Ok(json!({ "type": "done" }))
    }

    async fn carry_out_handoff(
        &mut self,
        target_agent: &str,
        note: Option<&str>,
        execute: bool,
    ) -> Result<Value, Refusal> {
        if self.is_read_only() {
            return Err(Refusal::ReadOnly);
        }
        let workspace = self.active_workspace().ok_or(Refusal::Gone)?;
        let (source_label, rows) = match self.chat.as_ref() {
            Some(chat) => {
                if let Some(shared) = &chat.agent_session {
                    let mut guard = shared.lock();
                    (agent_display_name(guard.agent), guard.snapshot().rows)
                } else if let Some(agent) = chat.agent {
                    (agent_display_name(agent), Vec::new())
                } else {
                    ("Cursor", chat.transcript.rows().to_vec())
                }
            }
            None => return Err(Refusal::Gone),
        };

        let prompt =
            handoff::build_prompt(source_label, std::path::Path::new(&workspace), &rows, note)
                .await;

        if target_agent == "cursor" {
            if !self.overview.borrow().has_workspace(&workspace) {
                return Err(Refusal::Failed(Error::Config(
                    "Cursor does not have this workspace open".into(),
                )));
            }
            self.chat = Some(Chat::new(Place::Draft(workspace.clone())));
            if execute {
                self.say(prompt, Vec::new()).await?;
                let session = self
                    .chat
                    .as_ref()
                    .and_then(Chat::session)
                    .map(ToOwned::to_owned);
                return Ok(json!({
                    "type": "handoff_done",
                    "agent": "cursor",
                    "workspace": workspace,
                    "session": session,
                }));
            }
            return Ok(json!({
                "type": "handoff_prepared",
                "agent": "cursor",
                "workspace": workspace,
                "prompt": prompt,
            }));
        }

        let target_kind = AgentKind::parse(target_agent).ok_or_else(|| {
            Refusal::Failed(Error::Config(format!(
                "unknown target agent: {target_agent}"
            )))
        })?;

        if !execute {
            self.chat = Some(Chat::for_agent(
                Place::Draft(workspace.clone()),
                target_kind,
            ));
            return Ok(json!({
                "type": "handoff_prepared",
                "agent": target_kind.as_str(),
                "workspace": workspace,
                "prompt": prompt,
            }));
        }

        let tree_baseline = checkpoint::capture_tree_baseline(std::path::Path::new(&workspace))
            .await
            .ok()
            .flatten();
        let shared = self
            .runtime
            .agents
            .create_and_send(
                target_kind,
                &workspace,
                Prompt {
                    text: &prompt,
                    images: &[],
                    grant: &self.grant.session,
                },
                None,
                None,
                None,
            )
            .await?;
        let id = shared.lock().id.clone();
        if let Some((root, tree)) = tree_baseline {
            if let Ok(baseline) = checkpoint::commit_baseline(&root, &tree, &id, &prompt).await {
                shared.lock().record_first_checkpoint(baseline);
            }
        }
        let notify = shared.lock().notify.subscribe();
        let mut next_chat = Chat::for_agent(Place::Session(id.clone()), target_kind);
        next_chat.agent_session = Some(shared);
        next_chat.agent_notify = Some(notify);
        self.chat = Some(next_chat);

        Ok(json!({
            "type": "handoff_done",
            "agent": target_kind.as_str(),
            "workspace": workspace,
            "session": id,
        }))
    }

    async fn carry_out_fork(
        &mut self,
        requested_session: Option<String>,
        turn: Option<usize>,
    ) -> Result<Value, Refusal> {
        let source_id = requested_session
            .map(|s| s.trim().to_owned())
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.chat
                    .as_ref()
                    .and_then(Chat::session)
                    .map(ToOwned::to_owned)
            })
            .ok_or(Refusal::Gone)?;

        if let Some((agent_kind, _)) = AgentKind::parse_session_id(&source_id) {
            let shared = match self
                .chat
                .as_ref()
                .filter(|chat| chat.session() == Some(source_id.as_str()))
                .and_then(|chat| chat.agent_session.clone())
            {
                Some(active) => Some(active),
                None => match self.runtime.agents.get_session(&source_id) {
                    Some(existing) => Some(existing),
                    None => self.runtime.agents.attach(&source_id).await.ok(),
                },
            };
            let (workspace, rows, mode, selected_model, effort) = if let Some(shared) = shared {
                let guard = shared.lock();
                (
                    guard.workspace.clone(),
                    guard.visible_rows().to_vec(),
                    guard.mode.clone(),
                    guard.selected_model.clone(),
                    guard.effort.clone(),
                )
            } else {
                let summary = self
                    .runtime
                    .agents
                    .summaries()
                    .into_iter()
                    .find(|item| item.id == source_id)
                    .ok_or(Refusal::Gone)?;
                (summary.workspace, Vec::new(), None, None, None)
            };
            if workspace.is_empty() {
                return Err(Refusal::Gone);
            }
            let seed = sessions::build_fork_seed(
                &source_id,
                agent_display_name(agent_kind),
                std::path::Path::new(&workspace),
                &rows,
                turn,
            )
            .await;
            let mut draft = Chat::for_agent(Place::Draft(workspace.clone()), agent_kind);
            draft.agent_mode = mode;
            draft.agent_model = selected_model;
            draft.agent_effort = effort;
            self.chat = Some(draft);
            return Ok(json!({
                "type": "forked",
                "sourceSession": source_id,
                "draft": workspace,
                "workspace": workspace,
                "agent": agent_kind.as_str(),
                "turn": seed.kept_turns,
                "totalTurns": seed.total_turns,
                "prompt": seed.prompt,
                "native": false,
            }));
        }

        if self.overview.borrow().is_ssh(&source_id) {
            return Err(Refusal::ReadOnly);
        }
        let workspace = self
            .overview
            .borrow()
            .workspace_of(&source_id)
            .or_else(|| {
                self.chat
                    .as_ref()
                    .filter(|chat| chat.session() == Some(source_id.as_str()))
                    .and_then(|_| self.active_workspace())
            })
            .ok_or(Refusal::Gone)?;

        let (rows, mode, model, context, effort) = match self
            .chat
            .as_ref()
            .filter(|chat| chat.session() == Some(source_id.as_str()))
        {
            Some(chat) => (
                chat.transcript.rows().to_vec(),
                chat.mode,
                chat.model.clone(),
                chat.context.clone(),
                chat.effort.clone(),
            ),
            None => (Vec::new(), None, None, None, None),
        };
        let (_, kept_turns, total_turns) = sessions::slice_rows_through_turn(&rows, turn);

        // Prefer native Cursor session fork when the requested turn maps to a known Cursor turn id.
        let native_branch = match turn {
            None => self
                .runtime
                .sessions
                .fork_session(&source_id, None)
                .await
                .ok(),
            Some(0) => None,
            Some(k) => {
                let items = checkpoint::list(std::path::Path::new(&workspace), &source_id).await;
                let turn_id = items
                    .get(k - 1)
                    .and_then(|cp| cp.cursor.as_ref())
                    .map(|cursor| cursor.turn_id.as_str())
                    .filter(|id| !id.is_empty());
                match turn_id {
                    Some(tid) => self.runtime.sessions.fork(&source_id, tid).await.ok(),
                    None => None,
                }
            }
        };

        if let Some(branch) = native_branch {
            let mut forked = Chat::new(Place::Session(branch));
            forked.mode = mode;
            forked.model = model;
            forked.context = context;
            forked.effort = effort;
            self.chat = Some(forked);
            self.reattach().await;
            return Ok(json!({
                "type": "forked",
                "sourceSession": source_id,
                "draft": Value::Null,
                "workspace": workspace,
                "agent": "cursor",
                "turn": kept_turns,
                "totalTurns": total_turns,
                "prompt": Value::Null,
                "native": true,
            }));
        }

        let seed = sessions::build_fork_seed(
            &source_id,
            "Cursor",
            std::path::Path::new(&workspace),
            &rows,
            turn,
        )
        .await;
        let mut draft = Chat::new(Place::Draft(workspace.clone()));
        draft.mode = mode;
        draft.model = model;
        draft.context = context;
        draft.effort = effort;
        self.chat = Some(draft);
        Ok(json!({
            "type": "forked",
            "sourceSession": source_id,
            "draft": workspace,
            "workspace": workspace,
            "agent": "cursor",
            "turn": seed.kept_turns,
            "totalTurns": seed.total_turns,
            "prompt": seed.prompt,
            "native": false,
        }))
    }

    async fn say(
        &mut self,
        text: String,
        images: Vec<Arc<super::images::Image>>,
    ) -> Result<bool, Refusal> {
        let model = self.model().await?.ok_or(Refusal::NoModel)?;
        // Official Cursor requests are forwarded byte-for-byte, outside the BYOK input path.
        if !images.is_empty()
            && !crate::cursor::compile::is_local_config_model_id(&model.model_id)
            && !model.model_id.starts_with(crate::plugin::ADAPTER_ID_PREFIX)
        {
            return Err(Refusal::Image(ImageError::Unsupported));
        }
        if self.chat.as_ref().is_some_and(|chat| chat.model.is_some())
            && self.runtime.models.find(&model.model_id).await?.is_none()
        {
            return Err(Refusal::NoModel);
        }
        let chat = self.chat.as_mut().ok_or(Refusal::Offline)?;
        let draft_workspace = match &chat.place {
            Place::Draft(workspace) => Some(workspace.clone()),
            Place::Session(_) => None,
        };
        if let Place::Draft(workspace) = &chat.place {
            if !self.overview.borrow().has_workspace(workspace) {
                return Err(Refusal::Gone);
            }
            let session = self.runtime.sessions.create(workspace).await?;
            chat.place = Place::Session(session);
            chat.sent = None;
        }
        if chat.events.is_none() {
            let session = chat.session().expect("a draft became a session above");
            chat.events = Some(self.runtime.cursor_events(session).await?);
        }
        let mode = chat.mode();
        let session = chat
            .session()
            .expect("a draft became a session above")
            .to_owned();
        let workspace = draft_workspace.or_else(|| self.overview.borrow().workspace_of(&session));
        let message = QueuedMessage::new(
            text,
            Settings::Cursor(mode, Box::new(model), images),
            self.grant.clone(),
        );
        let queue = self.runtime.queues.get(&session)?;
        queue::submit(&queue, self.runtime, &session, message, workspace, None).await
    }

    /// The model as the next message asks for it.
    async fn model(&mut self) -> Result<Option<pb::RequestedModel>> {
        let mut model = self.chosen().await?;
        if let (Some(model), Some(chat)) = (&mut model, &self.chat) {
            if let Some(context) = &chat.context {
                set_context(model, context);
            }
            if let Some(effort) = &chat.effort {
                set_effort(model, effort);
            }
        }
        Ok(model)
    }

    /// The phone's choice, else the conversation's, else the first configured.
    async fn chosen(&mut self) -> Result<Option<pb::RequestedModel>> {
        let Some(chat) = &self.chat else {
            return Ok(None);
        };
        let of_session = chat
            .session()
            .and_then(|session| self.overview.borrow().model(session));
        let id = match (&chat.model, of_session) {
            (Some(id), Some(model)) if model.model_id == *id => return Ok(Some(model)),
            (Some(id), _) => Some(id.clone()),
            (None, Some(model)) => return Ok(Some(model)),
            (None, None) => {
                let models = self.runtime.models.list().await?;
                models.into_iter().next().map(|model| model.id)
            }
        };
        Ok(id.map(|model_id| pb::RequestedModel {
            model_id,
            ..Default::default()
        }))
    }

    async fn relabel(&mut self) -> Result<()> {
        if self.chat.as_ref().is_some_and(|chat| chat.agent.is_some()) {
            return Ok(());
        }
        let shown = if self.is_read_only() {
            let kept = self.chat.as_ref().and_then(|chat| chat.kept.as_ref());
            let model = kept.and_then(|kept| kept.model.clone());
            model.map(|model| (model, Value::Null))
        } else if let Some(model) = self.model().await? {
            let known = self.runtime.models.find(&model.model_id).await?;
            let known = known.unwrap_or_else(|| {
                let id = model.model_id.clone();
                Model::named(id.clone(), id.clone(), id)
            });
            let tuning = known.tuning(&model);
            Some((known, tuning))
        } else {
            None
        };
        if let Some(chat) = &mut self.chat {
            chat.shown = shown;
        }
        Ok(())
    }

    fn is_read_only(&self) -> bool {
        self.chat.as_ref().is_some_and(|chat| {
            chat.kept.is_some()
                || chat
                    .session()
                    .is_some_and(|id| self.overview.borrow().is_ssh(id))
        })
    }

    async fn reattach(&mut self) {
        if self.chat.as_ref().is_some_and(|c| c.agent.is_some()) {
            return;
        }
        let read_only = self.is_read_only();
        let Some(chat) = &mut self.chat else { return };
        if read_only {
            return chat.read(&self.runtime.sessions).await;
        }
        if chat.events.is_some() {
            return;
        }
        let Some(session) = chat.session() else {
            return;
        };
        // Not connected: the next tick tries again.
        if let Ok(events) = self.runtime.cursor_events(session).await {
            chat.events = Some(events);
            chat.transcript = Transcript::default();
            chat.fresh = true;
        }
    }

    async fn hear(&mut self, event: Option<Result<pb::AgentHostSessionEvent>>) {
        let Some(chat) = &mut self.chat else { return };
        let event = match event {
            Some(Ok(event)) => event.event,
            Some(Err(error)) => {
                tracing::debug!(%error, "Cursor conversation lost");
                chat.events = None;
                return;
            }
            None => {
                chat.events = None;
                return;
            }
        };
        let Some(event) = event else { return };
        if let (true, Event::ConversationState(state), Some(session)) =
            (chat.fresh, &event, chat.session())
        {
            match self.runtime.sessions.history(session, state).await {
                Ok(turns) => {
                    chat.transcript.restore(turns);
                    chat.fresh = false;
                }
                Err(error) => tracing::warn!(%error, "cannot read the conversation so far"),
            }
        }
        // Buffer live shell terminal output per session for redacted remote client replay.
        if let (Event::InteractionUpdate(update), Some(session)) = (&event, chat.session()) {
            if let Some(pb::interaction_update::Message::ShellOutputDelta(delta)) = &update.message
            {
                let chunk = match delta.event.as_ref() {
                    Some(pb::shell_output_delta_update::Event::Stdout(out)) => out.data.as_str(),
                    Some(pb::shell_output_delta_update::Event::Stderr(err)) => err.data.as_str(),
                    _ => "",
                };
                if !chunk.is_empty() {
                    let _ = self.runtime.terminals.record(session, chunk.as_bytes());
                }
            }
        }
        // Once Cursor reports a mode, that is the one the phone asked for.
        chat.transcript.apply(event.clone());
        // An approval the phone said "always" to is answered before it can
        // reach the screen; the refusal is only logged, the turn stays asked.
        if let (Event::TurnAwaitingInput(asked), Some(session)) = (&event, chat.session()) {
            if let Some(kind) = approval_kind(asked) {
                if let Some(grant) = self.runtime.sessions.approval_grant(session, kind) {
                    let sessions = self.runtime.sessions.clone();
                    let asked = asked.clone();
                    let session = session.to_owned();
                    tokio::spawn(async move {
                        tokio::select! {
                            biased;
                            () = grant.cancelled() => {}
                            result = sessions.respond(&session, &asked, Verdict::Approve) => {
                                if let Err(error) = result {
                                    tracing::debug!(%error, "cannot always-answer an approval");
                                }
                            }
                        }
                    });
                }
            }
        }
    }
}

/// Resolves the oldest in-flight command reply without losing it on `tokio::select!` cancellation.
async fn next_pending_reply(pending: &mut VecDeque<PendingReply>) -> FinishedReply {
    let front = pending
        .front_mut()
        .expect("polled only when pending_replies is non-empty");
    let outcome = match &mut front.slot {
        ReplySlot::Ready(_) => None,
        ReplySlot::Pending(rx) => Some(rx.await),
    };
    let item = pending.pop_front().expect("front was just polled");
    let reply = match (item.slot, outcome) {
        (ReplySlot::Ready(reply), None) => reply,
        (ReplySlot::Pending(_), Some(Ok(reply))) => reply,
        (ReplySlot::Pending(_), Some(Err(_))) => CommandReply {
            result: Err(Refusal::Gone),
            session: None,
        },
        _ => unreachable!(),
    };
    FinishedReply {
        reply,
        unchanged: item.unchanged,
        verify_project_root: item.verify_project_root,
    }
}

/// The next Cursor event. CLI revisions are coalesced by the publication timer.
async fn heard(chat: &mut Option<Chat>) -> Option<Result<pb::AgentHostSessionEvent>> {
    match chat.as_mut().and_then(|chat| chat.events.as_mut()) {
        Some(events) => events.next().await,
        None => std::future::pending().await,
    }
}

/// The kind an approval asks for, in the same words the phone's page uses.
fn approval_kind(asked: &pb::AgentHostTurnAwaitingInput) -> Option<&'static str> {
    use pb::agent_host_approval_operation::Details;
    use pb::agent_host_turn_awaiting_input::Question;
    use pb::interaction_query::Query;
    match &asked.question {
        Some(Question::ExecApproval(request)) => match request
            .operation
            .as_ref()
            .and_then(|operation| operation.details.as_ref())
        {
            Some(Details::Shell(_)) => Some("command"),
            Some(Details::Write(_)) => Some("write"),
            Some(Details::Read(_)) => Some("read"),
            Some(Details::Delete(_)) => Some("delete"),
            Some(Details::Mcp(_)) => Some("mcp"),
            None => None,
        },
        Some(Question::InteractionQuery(query)) => match &query.query {
            Some(Query::WebSearchRequestQuery(_)) => Some("web_search"),
            Some(Query::WebFetchRequestQuery(_)) => Some("web_fetch"),
            Some(Query::SwitchModeRequestQuery(_)) => Some("switch_mode"),
            Some(Query::CreatePlanRequestQuery(_)) => Some("plan"),
            _ => None,
        },
        _ => None,
    }
}

#[cfg(test)]
#[path = "web_tests.rs"]
mod tests;
