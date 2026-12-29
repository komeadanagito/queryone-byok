//! Verifies desktop Codex synchronization over the same WebSocket as the IDE.
use super::*;

const ID: &str = "codex:t";

#[tokio::test]
async fn an_external_stop_is_bound_to_the_displayed_conversation_and_turn() {
    let computer = Computer::start().await;
    let shared = computer
        .runtime
        .agents
        .observe_test_codex(workspace_path(), |method, _| {
            assert_eq!(method, "thread/read");
            Ok(json!({"thread":{"turns":[{"id":"live","status":"inProgress","items":[]}]}}))
        })
        .await;
    let (_server, mut client) = desktop(&computer.runtime).await;
    assert_eq!(shared.lock().snapshot().status["externalTurnId"], "live");
    for (session, turn) in [("codex:other", "live"), (ID, "finished")] {
        let reply = client
            .command(json!({"type":"stop","session":session,"turnId":turn}))
            .await;
        assert_eq!(reply["code"], "gone", "{reply}");
        assert!(shared.lock().external_codex_running());
    }
    let mut phone = computer.phone().await;
    phone.say(json!({"attach":ID})).await;
    phone.hear_type("chat").await;
    let reply = phone
        .command(json!({"type":"stop","session":ID,"turnId":"live"}))
        .await;
    assert_eq!(reply["code"], "read_only", "{reply}");
    assert!(shared.lock().external_codex_running());
}

async fn desktop(runtime: &Workspace) -> (Server, Phone) {
    let runtime = runtime.clone();
    let server = Server::new(Router::new().route(
        "/ws",
        axum::routing::get(move |upgrade| async move { desktop_connection(upgrade, runtime) }),
    ))
    .await;
    let mut client = server.connect().await;
    client.hear_type("overview").await;
    client.say(json!({"attach":ID})).await;
    let chat = client.hear_type("chat").await;
    assert_eq!(chat["session"], ID, "{chat}");
    (server, client)
}

#[tokio::test]
async fn codex_without_a_pane_shows_only_the_selected_sessions_redacted_output_and_never_a_draft() {
    let computer = Computer::start().await;
    let shared = computer.runtime.agents.observe_test_codex(workspace_path(), |method, _| {
        assert_eq!(method, "thread/read");
        Ok(json!({"thread":{"turns":[{"items":[
            {"type":"userMessage","content":[{"type":"text","text":"run checks"}]},
            {"type":"commandExecution","id":"run","command":"npm test","aggregatedOutput":"PASS example\nAUTH_TOKEN=tok_987654321"},
            {"type":"agentMessage","text":"› looks like a draft"}
        ]}]}}))
    }).await;
    let (_server, mut client) = desktop(&computer.runtime).await;
    let draft = client
        .command(json!({"type":"terminal_screen","session":ID}))
        .await;
    assert!(
        draft["screen"].is_null() && draft["sessionOutput"].is_null(),
        "{draft}"
    );
    let read = json!({"type":"terminal_screen","session":ID,"includeOutput":true});
    let first = client.command(read.clone()).await;
    assert_eq!(first["type"], "done", "{first}");
    assert!(first["screen"].is_null());
    let output = first["sessionOutput"]
        .as_str()
        .expect("missing session output");
    assert!(
        output.contains("npm test") && output.contains("PASS example"),
        "{output}"
    );
    assert!(!output.contains("tok_987654321"));
    assert!(output.contains("looks like a draft"));
    shared.lock().transcript.complete_text("finished the tests");
    let latest = client.command(read.clone()).await;
    assert!(latest["sessionOutput"]
        .as_str()
        .unwrap()
        .contains("finished the tests"));
    let other = client
        .command(json!({"type":"terminal_screen","session":"codex:other","includeOutput":true}))
        .await;
    assert!(other["sessionOutput"].is_null());
    let mut mobile = computer.phone().await;
    mobile.say(json!({"attach":ID})).await;
    mobile.hear_type("chat").await;
    assert!(mobile.command(read).await["sessionOutput"].is_null());
}

#[tokio::test]
async fn desktop_sends_once_to_the_original_codex_writer_whether_idle_or_busy() {
    for running in [false, true] {
        let computer = Computer::start().await;
        let (tx, mut calls) = mpsc::unbounded_channel();
        let shared = computer.runtime.agents.observe_test_codex(workspace_path(), move |method, params| {
            assert_eq!(params["threadId"], "t");
            match method {
                "thread/read" => {
                    let status = if running { "inProgress" } else { "completed" };
                    Ok(json!({"thread":{"turns":[{"status":status, "items":[{"type":"agentMessage","text":"existing"}]}]}}))
                }
                "thread/resume" => {
                    assert!(!running, "observing a live turn must not try to take ownership");
                    Err(Error::Provider("codex: thread t already has an active writer".into()))
                }
                "thread/queue/add" => {
                    let client = params["clientUserMessageId"].as_str().unwrap();
                    assert!(uuid::Uuid::parse_str(client).is_ok());
                    assert_eq!(params["input"], json!([{"type":"text","text":"more context"}]));
                    tx.send(client.to_owned()).unwrap();
                    Ok(json!({"queuedSubmission":{"id":"native","clientUserMessageId":client,"input":params["input"]}}))
                }
                _ => panic!("unexpected {method}"),
            }
        }).await;
        let (_server, mut client) = desktop(&computer.runtime).await;
        let reply = client
            .command(json!({"type":"send","session":ID,"text":"more context"}))
            .await;
        assert_eq!(reply["type"], "done", "{reply}");
        assert_eq!(reply["queued"], true, "{reply}");
        assert!(
            calls.try_recv().is_ok(),
            "the native queue must receive the input now"
        );
        assert!(calls.try_recv().is_err());
        let mut state = shared.lock();
        let snapshot = state.snapshot();
        assert_eq!(
            snapshot.rows.len(),
            1,
            "only the real echo is a history row"
        );
        assert_eq!(snapshot.status["codexQueue"][0]["text"], "more context");
        assert_eq!(state.external_codex_running(), running);
        assert!(state.pending_checkpoint.is_none());
    }
}

#[tokio::test]
async fn concurrent_desktop_sends_reach_the_same_running_writer_in_order() {
    let computer = Computer::start().await;
    let runtime = &computer.runtime;
    let (tx, mut calls) = mpsc::unbounded_channel();
    let shared = runtime.agents.observe_test_codex(workspace_path(), move |method, params| match method {
        "thread/read" => Ok(json!({"thread":{"turns":[{"status":"inProgress","items":[]}]}})),
        "thread/queue/add" => {
            tx.send(params["input"][0]["text"].clone()).unwrap();
            Ok(json!({"queuedSubmission":{"id":"receipt","clientUserMessageId":params["clientUserMessageId"],"input":params["input"]}}))
        }
        _ => panic!("unexpected {method}"),
    }).await;
    let queue = runtime.queues.get(ID).ok().unwrap();
    let enqueue = |text: &str| {
        let message = QueuedMessage::new(
            text.to_owned(),
            Settings::Agent {
                images: vec![],
                model: None,
                mode: None,
                effort: None,
            },
            Grant::local(runtime.stop.clone()),
        );
        queue::submit(&queue, runtime, ID, message, None, Some(&shared))
    };
    let (a, b) = tokio::join!(biased; enqueue("first"), enqueue("second"));
    assert!(matches!(a, Ok(true)) && matches!(b, Ok(true)));
    assert_eq!(calls.try_recv().unwrap(), "first");
    let second = tokio::time::timeout(Duration::from_secs(1), calls.recv()).await;
    assert_eq!(second.ok().flatten(), Some(json!("second")));
    assert!(shared.lock().external_codex_running());
}

#[tokio::test]
async fn rejected_or_unconfirmed_input_never_reaches_a_second_thread() {
    for reason in ["different writer", "queue rejected", "bad receipt"] {
        let computer = Computer::start().await;
        let (tx, mut calls) = mpsc::unbounded_channel();
        let shared = computer
            .runtime
            .agents
            .observe_test_codex(workspace_path(), move |method, _| match method {
                "thread/read" => Ok(json!({"thread":{"turns":[]}})),
                "thread/resume" => {
                    let id = if reason == "different writer" {
                        "other"
                    } else {
                        "t"
                    };
                    Err(Error::Provider(format!(
                        "codex: thread {id} already has an active writer"
                    )))
                }
                "thread/queue/add" => {
                    tx.send(()).unwrap();
                    if reason == "queue rejected" {
                        Err(Error::Provider("codex: queue unavailable".into()))
                    } else {
                        Ok(json!({"queuedSubmission":{"id":"fail","clientUserMessageId":"wrong"}}))
                    }
                }
                _ => panic!("unexpected {method}"),
            })
            .await;
        let (_server, mut client) = desktop(&computer.runtime).await;
        let reply = client
            .command(json!({"type":"send","session":ID,"text":"keep my draft"}))
            .await;
        assert_eq!(reply["type"], "refused", "{reply}");
        assert_eq!(calls.try_recv().is_ok(), reason != "different writer");
        assert!(calls.try_recv().is_err());
        assert!(shared.lock().transcript.rows().is_empty());
    }
}
