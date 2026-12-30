//! Confirms desktop debug adapters answer real, independently framed DAP sessions.
use queryone_ide::{Ide, Output};
use serde_json::{json, Value};
use std::{path::PathBuf, sync::Arc, time::Duration};
use tokio::{sync::mpsc::unbounded_channel, time::timeout};

async fn exercise(adapter: &str) {
    let root = tempfile::tempdir().unwrap();
    let home = PathBuf::from(std::env::var_os("QUERYONE_IDE_HOME").unwrap());
    let ide = Ide::new(home);
    let (tx, mut rx) = unbounded_channel::<Value>();
    let output: Output = Arc::new(move |v| tx.send(v).is_ok());
    let request = serde_json::from_value(json!({"type":"debug","adapter":adapter})).unwrap();
    ide.request(root.path(), "debug", request, Some(output))
        .await
        .unwrap();
    for session in 0..(if adapter == "node" { 2 } else { 1 }) {
        let data=json!({"type":"request","seq":1,"command":"initialize","arguments":{
            "clientID":"queryone","adapterID":adapter,"pathFormat":"path","linesStartAt1":true,"columnsStartAt1":true,
            "supportsVariableType":true,"supportsStartDebuggingRequest":true
        }}).to_string();
        let send =
            serde_json::from_value(json!({"type":"write","session":session,"data":data})).unwrap();
        ide.request(root.path(), "debug", send, None).await.unwrap();
        loop {
            let event = timeout(Duration::from_secs(15), rx.recv())
                .await
                .unwrap()
                .unwrap();
            if event["type"] == "message" {
                let message: Value = serde_json::from_str(event["data"].as_str().unwrap()).unwrap();
                if message["command"] == "initialize" {
                    assert_eq!(event["session"].as_u64().unwrap_or(0), session);
                    assert_eq!(message["success"], true, "{message}");
                    assert_eq!(
                        message["body"]["supportsConfigurationDoneRequest"], true,
                        "{message}"
                    );
                    break;
                }
            } else if event["type"] == "exit" {
                panic!("{adapter}: {event}");
            } else {
                eprintln!("{adapter}: {event}");
            }
        }
    }
    ide.request(
        root.path(),
        "debug",
        serde_json::from_value(json!({"type":"stop"})).unwrap(),
        None,
    )
    .await
    .unwrap();
    timeout(Duration::from_secs(5), async {
        while let Some(event) = rx.recv().await {
            if event["type"] == "exit" {
                assert_eq!(event["stopped"], true);
                return;
            }
        }
        panic!("missing adapter exit status")
    })
    .await
    .unwrap();
}

#[tokio::test]
#[ignore = "requires debugpy and LLDB"]
async fn stdio_adapters_can_initialize_and_stop() {
    exercise("python").await;
    exercise("lldb").await;
}

#[tokio::test]
#[ignore = "requires JS debugger in the IDE tools directory"]
async fn node_child_target_gets_a_second_connection_to_the_same_adapter() {
    exercise("node").await;
}

#[tokio::test]
#[ignore = "requires Delve"]
async fn delve_listens_only_on_an_adapter_selected_loopback_port() {
    exercise("go").await;
}

#[tokio::test]
async fn an_already_installed_debugger_reports_success_not_user_cancellation() {
    let root = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let adapter = home.path().join("js-debug/src/dapDebugServer.js");
    std::fs::create_dir_all(adapter.parent().unwrap()).unwrap();
    std::fs::write(&adapter, "// installed").unwrap();
    let ide = Ide::new(home.path().to_owned());
    let (tx, mut rx) = unbounded_channel::<Value>();
    let request = serde_json::from_value(json!({"type":"setup","package":"jsDebug"})).unwrap();
    ide.request(
        root.path(),
        "setup",
        request,
        Some(Arc::new(move |v| tx.send(v).is_ok())),
    )
    .await
    .unwrap();
    let event = timeout(Duration::from_secs(3), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(event, json!({"type":"exit","code":0,"stopped":false}));
}

#[tokio::test]
#[ignore = "downloads pinned official debug adapters to an isolated directory"]
async fn managed_debuggers_install_outside_the_project() {
    let root = tempfile::tempdir().unwrap();
    let home = PathBuf::from(std::env::var_os("QUERYONE_IDE_INSTALL_TEST").unwrap());
    let ide = Ide::new(home.clone());
    for (package, file) in [
        ("jsDebug", "js-debug/src/dapDebugServer.js"),
        (
            "delve",
            if cfg!(windows) {
                "go/dlv.exe"
            } else {
                "go/dlv"
            },
        ),
    ] {
        let (tx, mut rx) = unbounded_channel::<Value>();
        let request = serde_json::from_value(json!({"type":"setup","package":package})).unwrap();
        ide.request(
            root.path(),
            "debug",
            request,
            Some(Arc::new(move |v| tx.send(v).is_ok())),
        )
        .await
        .unwrap();
        loop {
            let event = timeout(Duration::from_secs(250), rx.recv())
                .await
                .unwrap()
                .unwrap();
            if event["type"] == "exit" {
                assert_eq!(event["code"], 0, "{event}");
                assert_eq!(event["stopped"], false, "{event}");
                break;
            }
            eprintln!("{}", event["text"]);
        }
        assert!(home.join(file).is_file());
    }
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 0);
}
