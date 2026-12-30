//! Exercises the same project-scoped JSON channel that a desktop editor opens.
use queryone_ide::{Ide, Output};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Arc, time::Duration};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};
use tokio::time::timeout;
use url::Url;

struct Client {
    ide: Ide,
    dir: tempfile::TempDir,
    messages: UnboundedReceiver<Value>,
}

impl Client {
    async fn start(tool: &str, fixture: &[(&str, &str)]) -> Self {
        let dir = tempfile::Builder::new()
            .prefix("queryone-语言-")
            .tempdir()
            .unwrap();
        for (file, text) in fixture {
            fs::write(dir.path().join(file), text).unwrap();
        }
        let home = std::env::var_os("QUERYONE_IDE_HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| dir.path().join("tools"));
        let ide = Ide::new(home);
        let (tx, messages) = unbounded_channel();
        let output: Output = Arc::new(move |v| tx.send(v).is_ok());
        let request = serde_json::from_value(json!({"type":"service","tool":tool})).unwrap();
        ide.request(dir.path(), "language", request, Some(output))
            .await
            .unwrap();
        let mut client = Self { ide, dir, messages };
        let uri = client.uri("");
        client
            .send(json!({"id":1,"method":"initialize","params":{
                "processId":null, "rootUri":uri, "workspaceFolders":[{"uri":uri,"name":"fixture"}],
                "capabilities":{"textDocument":{"publishDiagnostics":{"versionSupport":true}}}
            }}))
            .await;
        let response = client.response(1).await;
        assert!(
            response["capabilities"]["definitionProvider"] != false
                && !response["capabilities"]["definitionProvider"].is_null(),
            "{response}"
        );
        client
            .send(json!({"method":"initialized","params":{}}))
            .await;
        client
    }
    fn uri(&self, file: &str) -> String {
        Url::from_file_path(if file.is_empty() {
            self.dir.path().to_owned()
        } else {
            self.dir.path().join(file)
        })
        .unwrap()
        .to_string()
    }
    async fn send(&self, mut message: Value) {
        message["jsonrpc"] = json!("2.0");
        let packet =
            serde_json::from_value(json!({"type":"write","data":message.to_string()})).unwrap();
        self.ide
            .request(self.dir.path(), "language", packet, None)
            .await
            .unwrap();
    }
    async fn next(&mut self) -> Value {
        loop {
            let event = timeout(Duration::from_secs(40), self.messages.recv())
                .await
                .unwrap()
                .unwrap();
            match event["type"].as_str().unwrap() {
                "message" => {
                    let message: Value =
                        serde_json::from_str(event["data"].as_str().unwrap()).unwrap();
                    if std::env::var_os("TRACE_IDE").is_some() {
                        eprintln!(
                            "message {}",
                            message.to_string().chars().take(650).collect::<String>()
                        );
                    }
                    if message.get("id").is_some() && message.get("method").is_some() {
                        let result = if message["method"] == "workspace/configuration" {
                            json!(vec![
                                Value::Null;
                                message["params"]["items"].as_array().unwrap().len()
                            ])
                        } else {
                            Value::Null
                        };
                        self.send(json!({"id":message["id"],"result":result})).await;
                        continue;
                    }
                    return message;
                }
                "stderr" => eprintln!("{}", event["text"]),
                _ => panic!("Language service terminated unexpectedly: {event}"),
            }
        }
    }
    async fn reply(&mut self, id: i32) -> Value {
        loop {
            let response = self.next().await;
            if response["id"] == id {
                return response;
            }
        }
    }
    async fn response(&mut self, id: i32) -> Value {
        let response = self.reply(id).await;
        assert!(response.get("error").is_none(), "{response}");
        response["result"].clone()
    }
    async fn open(&self, file: &str, language: &str, text: &str) {
        self.send(
            json!({"method":"textDocument/didOpen","params":{"textDocument":{
                "uri":self.uri(file),"version":1,"languageId":language,"text":text
            }}}),
        )
        .await;
    }
    async fn stop(self) {
        self.ide
            .request(
                self.dir.path(),
                "language",
                serde_json::from_value(json!({"type":"stop"})).unwrap(),
                None,
            )
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn missing_language_tools_fail_without_leaking_a_registered_channel() {
    let root = tempfile::tempdir().unwrap();
    let ide = Ide::new(root.path().join("tools"));
    for _ in 0..2 {
        let request = serde_json::from_value(
            json!({"type":"service","tool":"rust","program":"queryone-no-server-xyz"}),
        )
        .unwrap();
        let error = ide
            .request(root.path(), "test", request, Some(Arc::new(|_| true)))
            .await
            .unwrap_err();
        assert!(error.contains("queryone-no-server-xyz"), "{error}");
    }
}

#[tokio::test]
#[ignore = "requires installed typescript-language-server and typescript"]
async fn unsaved_typescript_completes_navigates_renames_and_reports_real_errors() {
    let mut client = Client::start(
        "typescript",
        &[
            ("tsconfig.json", r#"{"compilerOptions":{"strict":true}}"#),
            (
                "player.ts",
                "export const player = { jump: () => 7, speed: 2 };\n",
            ),
            ("main.ts", "// disk\n"),
        ],
    )
    .await;
    client.open("main.ts","typescript","import { player } from './player';\nconst 分数: string = player.jump();\n// 🌍\nplayer.").await;
    let doc = json!({"uri":client.uri("main.ts")});
    // The server acknowledges initialization before its TypeScript project index exists.
    let mismatch = |v: &Value| {
        v["method"] == "textDocument/publishDiagnostics"
            && v["params"]["diagnostics"].to_string().contains("2322")
    };
    timeout(Duration::from_secs(20), async {
        while !mismatch(&client.next().await) {}
    })
    .await
    .unwrap();
    client.send(json!({"id":2,"method":"textDocument/completion","params":{"textDocument":doc,"position":{"line":3,"character":7}}})).await;
    let list = client.response(2).await;
    assert!(
        list.get("items")
            .unwrap_or(&list)
            .as_array()
            .unwrap()
            .iter()
            .any(|i| i["label"] == "jump"),
        "{list}"
    );
    for (id, method) in [(3, "definition"), (4, "references"), (5, "rename")] {
        client.send(json!({"id":id,"method":format!("textDocument/{method}"),"params":{"textDocument":doc,"position":{"line":1,"character":27},"context":{"includeDeclaration":true},"newName":"hop"}})).await;
        let result = client.response(id).await.to_string();
        assert!(result.contains("player.ts"), "{method}: {result}");
        if id != 3 {
            assert!(result.contains("main.ts"), "{result}");
        }
        if id == 5 {
            assert!(result.contains("hop"), "{result}");
        }
    }
    assert_eq!(
        fs::read_to_string(client.dir.path().join("main.ts")).unwrap(),
        "// disk\n"
    );
    client.stop().await;
}

#[tokio::test]
#[ignore = "requires Pyright, rust-analyzer, gopls and clangd on the test host"]
async fn native_servers_answer_a_real_definition_request() {
    for (tool, file, source, language, character) in [
        (
            "python",
            "main.py",
            "def answer(): return 42\nprint(answer())\n",
            "python",
            8,
        ),
        (
            "rust",
            "main.rs",
            "fn answer() -> i32 {42}\nfn main() { answer(); }\n",
            "rust",
            14,
        ),
        (
            "go",
            "main.go",
            "package main\nfunc main() { answer() }\nfunc answer() int { return 42 }\n",
            "go",
            16,
        ),
        (
            "cpp",
            "main.cpp",
            "int answer() { return 42; }\nint main() { return answer(); }\n",
            "cpp",
            22,
        ),
    ] {
        let mut fixture = vec![(file, source)];
        if tool == "rust" {
            fixture.push(("Cargo.toml","[package]\nname=\"demo\"\nversion=\"0.1.0\"\nedition=\"2021\"\n[[bin]]\nname=\"demo\"\npath=\"main.rs\"\n"));
        }
        if tool == "go" {
            fixture.push(("go.mod", "module demo\n\ngo 1.21\n"));
        }
        let mut client = Client::start(tool, &fixture).await;
        client.open(file, language, source).await;
        for attempt in 2..=42 {
            client.send(json!({"id":attempt,"method":"textDocument/definition","params":{"textDocument":{"uri":client.uri(file)},"position":{"line":1,"character":character}}})).await;
            let reply = client.reply(attempt).await;
            // rust-analyzer invalidates lookups with ContentModified during the first workspace scan.
            assert!(
                reply.get("error").is_none() || reply["error"]["code"] == -32801,
                "{tool}: {reply}"
            );
            let result = &reply["result"];
            if result.to_string().contains(file) {
                eprintln!("{tool}: {result}");
                break;
            }
            assert!(attempt < 42, "{tool} did not resolve answer(): {reply}");
            tokio::time::sleep(Duration::from_millis(250)).await;
        }
        client.stop().await;
    }
}
