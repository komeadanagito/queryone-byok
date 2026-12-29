//! Interrupts one observed turn over the original Codex daemon's control socket.
use super::{build_command, initialize_params, resolve_executable, ManagedChild};
use crate::{Error, Result};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio_tungstenite::{tungstenite::Message, WebSocketStream};

pub(in crate::remote::agents) async fn through_daemon(thread: &str, turn: &str) -> Result<()> {
    // An independent app-server can read the rollout but cannot interrupt its writer.
    // The CLI proxy carries WebSocket frames over stdio to the existing local daemon.
    let exe = resolve_executable("codex")
        .ok_or_else(|| Error::Config("codex CLI is not installed on PATH".into()))?;
    let mut command = build_command(&exe, &["app-server", "proxy"], None);
    via_proxy(&mut command, thread, turn).await
}

pub(super) async fn via_proxy(
    command: &mut tokio::process::Command,
    thread: &str,
    turn: &str,
) -> Result<()> {
    let mut child = command.stderr(std::process::Stdio::null()).spawn()?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| Error::Config("Codex proxy stdout is not piped".into()))?;
    let stdin = child
        .stdin
        .take()
        .ok_or_else(|| Error::Config("Codex proxy stdin is not piped".into()))?;
    let _proxy = ManagedChild::new(child);
    interrupt(tokio::io::join(stdout, stdin), thread, turn).await
}

fn transport_error(error: tokio_tungstenite::tungstenite::Error) -> Error {
    Error::Provider(format!("Codex control socket: {error}"))
}

pub(super) async fn connect<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
) -> Result<WebSocketStream<S>> {
    let (mut ws, _) = tokio_tungstenite::client_async("ws://localhost/", stream)
        .await
        .map_err(transport_error)?;
    request(&mut ws, 1, "initialize", initialize_params()).await?;
    ws.send(Message::Text(
        json!({"method":"initialized","params":{}})
            .to_string()
            .into(),
    ))
    .await
    .map_err(transport_error)?;
    Ok(ws)
}

async fn interrupt<S: AsyncRead + AsyncWrite + Unpin>(
    stream: S,
    thread: &str,
    turn: &str,
) -> Result<()> {
    let mut ws = connect(stream).await?;
    request(
        &mut ws,
        2,
        "turn/interrupt",
        json!({"threadId":thread,"turnId":turn}),
    )
    .await?;
    Ok(())
}

pub(super) async fn request<S: AsyncRead + AsyncWrite + Unpin>(
    ws: &mut WebSocketStream<S>,
    id: u64,
    method: &str,
    params: Value,
) -> Result<Value> {
    let request = json!({"id":id,"method":method,"params":params});
    ws.send(Message::Text(request.to_string().into()))
        .await
        .map_err(transport_error)?;
    while let Some(frame) = ws.next().await {
        let Message::Text(text) = frame.map_err(transport_error)? else {
            continue;
        };
        let mut reply: Value = serde_json::from_str(&text)?;
        if reply.get("method").is_some() || reply["id"] != id {
            continue;
        }
        if reply.get("error").is_some() || !reply["result"].is_object() {
            return Err(Error::Provider(format!(
                "Codex daemon did not confirm {method}"
            )));
        }
        return Ok(reply["result"].take());
    }
    Err(Error::Provider(format!(
        "Codex control socket closed before {method} was confirmed"
    )))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_the_owner_acknowledging_the_displayed_turn_confirms_a_stop() {
        for outcome in ["accepted", "stale", "disconnected"] {
            let (client, server) = tokio::io::duplex(8192);
            let owner = async {
                let mut ws = tokio_tungstenite::accept_async(server).await.unwrap();
                let mut methods = vec![];
                while let Some(Ok(Message::Text(text))) = ws.next().await {
                    let msg: Value = serde_json::from_str(&text).unwrap();
                    let method = msg["method"].as_str().unwrap();
                    methods.push(method.to_owned());
                    let response = match method {
                        "initialize" => json!({"id":msg["id"],"result":{}}),
                        "initialized" => continue,
                        "turn/interrupt" => {
                            assert_eq!(
                                msg["params"],
                                json!({"threadId":"thread","turnId":"current"})
                            );
                            ws.send(Message::Text(
                                json!({"method":"turn/started","params":{}})
                                    .to_string()
                                    .into(),
                            ))
                            .await
                            .unwrap();
                            match outcome {
                                "accepted" => json!({"id":msg["id"],"result":{}}),
                                "stale" => {
                                    json!({"id":msg["id"],"error":{"message":"turn changed"}})
                                }
                                _ => break,
                            }
                        }
                        _ => panic!("a stop must never resume the thread or submit a prompt"),
                    };
                    ws.send(Message::Text(response.to_string().into()))
                        .await
                        .unwrap();
                    if method == "turn/interrupt" {
                        break;
                    }
                }
                assert_eq!(methods, ["initialize", "initialized", "turn/interrupt"]);
            };
            let (result, ()) = tokio::join!(interrupt(client, "thread", "current"), owner);
            assert_eq!(result.is_ok(), outcome == "accepted");
        }
    }
}
