//! Exposes account summaries and fixed local actions, never credential bodies or CLI output.
use crate::local_app::agent_accounts::{Accounts, Action, Failure, Summary, Tool};
use axum::{
    body::Body,
    extract::Path,
    http::{
        header::{CACHE_CONTROL, CONTENT_TYPE},
        StatusCode,
    },
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};

pub(super) async fn list(Path(tool): Path<Tool>) -> Response {
    respond(execute(tool, Action::List).await)
}

pub(super) async fn plan(Path((tool, id)): Path<(Tool, String)>) -> Response {
    let mut denied = false;
    let plan_label = match Accounts::system(tool) {
        Ok(accounts) if tool == Tool::Grok => accounts.grok_plan(&id).await,
        Ok(accounts) if tool == Tool::Opencode => accounts
            .go_usage("official", Some(&id))
            .await
            .and_then(|quota| {
                denied = quota.status == "unauthorized";
                quota.plan_label
            }),
        _ => None,
    };
    (
        [(CACHE_CONTROL, "no-store")],
        Json(json!({"plan_label":plan_label,"denied":denied})),
    )
        .into_response()
}

pub(super) async fn update(Path(tool): Path<Tool>, Json(input): Json<Value>) -> Response {
    // Typed extractor errors can include values from the submitted credential file.
    let Ok(action) = serde_json::from_value(input) else {
        return respond(Err(Failure::InvalidFile));
    };
    if matches!(action, Action::Login {}) {
        return login(tool);
    }
    respond(execute(tool, action).await)
}

async fn execute(tool: Tool, action: Action) -> Result<Vec<Summary>, Failure> {
    Accounts::system(tool)?.run(action).await
}

// The response owns the CLI future. Disconnecting or cancelling drops the
// whole login, including its temporary profile, without publishing credentials.
fn login(tool: Tool) -> Response {
    let accounts = match Accounts::system(tool) {
        Ok(accounts) => accounts,
        Err(err) => return respond(Err(err)),
    };
    let events = async_stream::stream! {
        let (send,mut prompts)=tokio::sync::mpsc::channel(1);
        let sign_in=accounts.login(send);
        tokio::pin!(sign_in);
        let mut timer=tokio::time::interval(std::time::Duration::from_secs(2));
        loop {
            let (event,done)=tokio::select!{
                result=&mut sign_in=>{
                    let last=match result {
                        Ok(entries)=>json!({"accounts":entries}),
                        Err(e)=>json!({"message":e}),
                    };
                    (last.to_string(),true)
                }
                Some(url)=prompts.recv()=>(json!({"url":url}).to_string(),false),
                _=timer.tick()=>(String::new(),false),
            };
            yield Ok::<_,std::convert::Infallible>(format!("{event}\n"));
            if done { break; }
        }
    };
    (
        [
            (CACHE_CONTROL, "no-store"),
            (CONTENT_TYPE, "application/x-ndjson"),
        ],
        Body::from_stream(events),
    )
        .into_response()
}

fn respond(result: Result<Vec<Summary>, Failure>) -> Response {
    let headers = [(CACHE_CONTROL, "no-store")];
    match result {
        Ok(entries) => (headers, Json(entries)).into_response(),
        Err(failure) => (
            StatusCode::BAD_REQUEST,
            headers,
            Json(json!({"message":failure})),
        )
            .into_response(),
    }
}
