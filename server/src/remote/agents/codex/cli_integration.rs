//! Exercises independent Codex clients against a temporary home and a loopback-only model.
use super::*;
use std::{path::Path, time::Duration};
use tokio::sync::oneshot;

fn isolated(home: &Path, cwd: &str, args: &[&str]) -> tokio::process::Command {
    let exe = resolve_executable("codex").expect("Codex CLI on PATH");
    let mut cmd = build_command(&exe, args, Some(cwd));
    cmd.env_clear();
    for key in [
        "PATH",
        "PATHEXT",
        "SystemRoot",
        "ComSpec",
        "WINDIR",
        "TEMP",
        "TMP",
        "SystemDrive",
    ] {
        if let Some(value) = std::env::var_os(key) {
            cmd.env(key, value);
        }
    }
    for key in [
        "CODEX_HOME",
        "HOME",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
    ] {
        cmd.env(key, home);
    }
    cmd.env("HTTPS_PROXY", "http://127.0.0.1:1")
        .env("NO_PROXY", "127.0.0.1");
    cmd
}

async fn client(home: &Path, cwd: &str) -> CodexConnection {
    let cmd = isolated(home, cwd, &["app-server"]);
    let (rpc, _events, child) = JsonRpcProcess::spawn(cmd, "codex").unwrap();
    rpc.request(
        "initialize",
        json!({
            "clientInfo":{"name":"queryone_test","version":"1"},
            "capabilities":{"experimentalApi":true}
        }),
    )
    .await
    .unwrap();
    rpc.notify("initialized", json!({})).unwrap();
    CodexConnection {
        rpc,
        child: Arc::new(AsyncMutex::new(Some(child))),
    }
}

async fn await_history(
    driver: &CodexDriver,
    id: &str,
    shared: &SharedSession,
    count: usize,
    running: bool,
) {
    tokio::time::timeout(Duration::from_secs(12), async {
        loop {
            driver.attach(id, shared).await.unwrap();
            {
                let session = shared.lock();
                if session.transcript.rows().len() >= count
                    && session.external_codex_running() == running
                {
                    return;
                }
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("the observer should see the original client's turn");
}

async fn next(requests: &mut mpsc::UnboundedReceiver<oneshot::Sender<()>>) -> oneshot::Sender<()> {
    tokio::time::timeout(Duration::from_secs(20), requests.recv())
        .await
        .expect("the original Codex client should start the next turn")
        .unwrap()
}

async fn loopback(
    home: &Path,
    cwd: &str,
) -> (
    tokio::task::JoinHandle<()>,
    mpsc::UnboundedReceiver<oneshot::Sender<()>>,
) {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let (ready, requests) = mpsc::unbounded_channel();
    let router = axum::Router::new().route("/v1/responses", axum::routing::post(move || {
        let ready = ready.clone();
        async move {
            let (release, barrier) = oneshot::channel::<()>();
            ready.send(release).unwrap();
            let _ = barrier.await;
            let response = json!({"id":uuid::Uuid::new_v4().to_string(),"object":"response","model":"demo","status":"in_progress","output":[]});
            let item = json!({"id":uuid::Uuid::new_v4().to_string(),"type":"message","role":"assistant","content":[{"type":"output_text","text":"local reply"}]});
            let frames = [
                json!({"type":"response.created","response":response}),
                json!({"type":"response.output_item.done","output_index":0,"item":item}),
                json!({"type":"response.completed","response":{"id":response["id"],"status":"completed","object":"response","output":[item]}}),
            ];
            let stream = frames.iter().map(|frame| format!("event: {}\ndata: {frame}\n\n", frame["type"].as_str().unwrap())).collect::<String>();
            ([("content-type","text/event-stream")], stream)
        }
    }));
    let server = tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    std::fs::write(
        home.join("config.toml"),
        format!(
            r#"
        model = "demo"
        model_provider = "loopback"
        check_for_update_on_startup = false
        [model_providers.loopback]
        name = "Loopback test"
        base_url = "http://{address}/v1"
        wire_api = "responses"
        requires_openai_auth = false
        [projects.{cwd:?}]
        trust_level = "trusted"
    "#
        ),
    )
    .unwrap();

    (server, requests)
}

#[tokio::test]
#[ignore = "requires a native Codex executable supporting app-server proxy on PATH"]
async fn the_original_daemon_ignores_a_stale_stop_and_interrupts_only_the_active_turn() {
    let home = tempfile::tempdir().unwrap();
    let cwd = home.path().to_str().unwrap();
    let (server, mut requests) = loopback(home.path(), cwd).await;
    let mut cmd = isolated(home.path(), cwd, &["app-server", "--listen", "unix://"]);
    // The test owns the daemon. A Windows .cmd wrapper could outlive its parent.
    #[cfg(windows)]
    assert!(
        Path::new(cmd.as_std().get_program()).is_absolute(),
        "place the native codex.exe first on PATH"
    );
    let mut daemon = ManagedChild::new(cmd.spawn().unwrap());
    let proxy = || isolated(home.path(), cwd, &["app-server", "proxy"]);
    let (mut owner, _client) = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            assert!(daemon.try_wait().unwrap().is_none());
            let mut child = proxy().spawn().unwrap();
            let stream = tokio::io::join(child.stdout.take().unwrap(), child.stdin.take().unwrap());
            if let Ok(ws) = interrupt::connect(stream).await {
                break (ws, ManagedChild::new(child));
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    })
    .await
    .expect("the temporary daemon should accept a connection");
    let start = interrupt::request(
        &mut owner,
        2,
        "thread/start",
        json!({"cwd":cwd,"sandbox":"read-only","approvalPolicy":"never"}),
    )
    .await
    .unwrap();
    let thread = start["thread"]["id"].as_str().unwrap();
    let started = interrupt::request(
        &mut owner,
        3,
        "turn/start",
        json!({"threadId":thread,"input":[{"type":"text","text":"local test"}]}),
    )
    .await
    .unwrap();
    let turn = started["turn"]["id"].as_str().unwrap();
    let _hold = next(&mut requests).await;
    let hub = AgentHub::new();
    let driver = &hub.inner.codex;
    *driver.state.client.lock() = Some(client(home.path(), cwd).await);
    let id = AgentKind::Codex.format_session_id(thread);
    let shared = hub.get_or_create_session(&id, AgentKind::Codex, cwd.into(), "test".into());
    shared.lock().open = true;
    await_history(driver, thread, &shared, 1, true).await;
    assert_eq!(shared.lock().snapshot().status["externalTurnId"], turn);
    assert!(interrupt::via_proxy(&mut proxy(), thread, thread)
        .await
        .is_err());
    tokio::time::timeout(
        Duration::from_secs(5),
        interrupt::via_proxy(&mut proxy(), thread, turn),
    )
    .await
    .unwrap()
    .unwrap();
    await_history(driver, thread, &shared, 1, false).await;
    let after = interrupt::request(
        &mut owner,
        4,
        "thread/read",
        json!({"threadId":thread,"includeTurns":true}),
    )
    .await
    .unwrap();
    assert_eq!(after["thread"]["turns"][0]["status"], "interrupted");
    driver.shutdown().await;
    daemon.terminate().await;
    server.abort();
}

#[tokio::test]
#[ignore = "requires an installed Codex CLI with thread/queue/add"]
async fn the_original_client_handles_desktop_input_during_a_turn_and_after_it_finishes() {
    let home = tempfile::tempdir().unwrap();
    let project = home.path().join("project");
    std::fs::create_dir(&project).unwrap();
    let cwd = project.to_str().unwrap();
    let (server, mut requests) = loopback(home.path(), cwd).await;
    let owner = client(home.path(), cwd).await;
    let hub = AgentHub::new();
    let driver = &hub.inner.codex;
    *driver.state.client.lock() = Some(client(home.path(), cwd).await);
    let thread = owner
        .rpc
        .request(
            "thread/start",
            json!({"cwd":cwd,"sandbox":"read-only","approvalPolicy":"never"}),
        )
        .await
        .unwrap();
    let id = thread["thread"]["id"].as_str().unwrap();
    let session = AgentKind::Codex.format_session_id(id);
    let shared = hub.get_or_create_session(&session, AgentKind::Codex, cwd.into(), "test".into());
    shared.lock().open = true;
    owner
        .rpc
        .request(
            "turn/start",
            json!({"threadId":id,"input":[{"type":"text","text":"original"}]}),
        )
        .await
        .unwrap();
    let first = next(&mut requests).await;
    await_history(driver, id, &shared, 1, true).await;
    assert!(shared.lock().external_codex_running());
    assert!(hub
        .queue_external_codex(&session, Prompt::text("while running"))
        .await
        .unwrap());
    first.send(()).unwrap();
    next(&mut requests).await.send(()).unwrap();
    await_history(driver, id, &shared, 4, false).await;
    assert!(!shared.lock().external_codex_running());
    assert!(hub
        .queue_external_codex(&session, Prompt::text("while idle"))
        .await
        .unwrap());
    next(&mut requests).await.send(()).unwrap();
    await_history(driver, id, &shared, 6, false).await;
    let seen = owner
        .rpc
        .request("thread/read", json!({"threadId":id,"includeTurns":true}))
        .await
        .unwrap();
    assert_eq!(seen["thread"]["turns"].as_array().unwrap().len(), 3);
    driver.refresh_queue(id, &shared).await;
    {
        let state = shared.lock();
        assert!(state.codex_queue.is_empty());
        assert!(state.observing_codex);
        let texts = state
            .transcript
            .rows()
            .iter()
            .map(|row| row.text())
            .collect::<Vec<_>>();
        assert_eq!(
            texts,
            [
                "original",
                "local reply",
                "while running",
                "local reply",
                "while idle",
                "local reply"
            ]
        );
    }
    driver.shutdown().await;
    owner.child.lock().await.take().unwrap().terminate().await;
    server.abort();
}
