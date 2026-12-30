//! Verifies managed tool isolation and formatting of in-memory buffers.
use queryone_ide::{Ide, Output};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Arc, time::Duration};
use tokio::time::timeout;

#[tokio::test]
async fn formatting_refuses_a_non_project_file_and_unrecognized_formats() {
    let dir = tempfile::tempdir().unwrap();
    let ide = Ide::new(dir.path().join("home"));
    fs::write(dir.path().join("text.txt"), "disk").unwrap();
    for path in ["../elsewhere.py", "text.txt"] {
        let request =
            serde_json::from_value(json!({"type":"format","path":path,"text":"buffer"})).unwrap();
        assert!(ide
            .request(dir.path(), "format", request, None)
            .await
            .is_err());
    }
}

#[tokio::test]
#[ignore = "requires Ruff and managed Prettier installations"]
async fn formatters_use_the_unsaved_buffer_and_do_not_alter_the_source() {
    let dir = tempfile::tempdir().unwrap();
    let home = PathBuf::from(std::env::var_os("QUERYONE_IDE_HOME").unwrap());
    let ide = Ide::new(home);
    for (file, source, expected) in [
        (
            "test.py",
            "value={\"name\":\"玩家\"}",
            "value = {\"name\": \"玩家\"}\n",
        ),
        ("data.json", "{\"player\":42}", "{ \"player\": 42 }\n"),
    ] {
        fs::write(dir.path().join(file), "disk").unwrap();
        let request =
            serde_json::from_value(json!({"type":"format","path":file,"text":source})).unwrap();
        let result = ide
            .request(dir.path(), "format", request, None)
            .await
            .unwrap();
        assert_eq!(result, expected);
        assert_eq!(fs::read_to_string(dir.path().join(file)).unwrap(), "disk");
    }
}

#[tokio::test]
#[ignore = "downloads curated tools into an isolated test installation"]
async fn managed_tools_install_outside_the_project_and_are_discoverable() {
    let dir = tempfile::tempdir().unwrap();
    let home = PathBuf::from(std::env::var_os("QUERYONE_IDE_INSTALL_TEST").unwrap());
    let ide = Ide::new(home.clone());
    for (package, file) in [
        (
            "node",
            "node_modules/typescript-language-server/lib/cli.mjs",
        ),
        ("python", "python/debugpy/__init__.py"),
    ] {
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Value>();
        let out: Output = Arc::new(move |event| tx.send(event).is_ok());
        let request = serde_json::from_value(json!({"type":"setup","package":package})).unwrap();
        ide.request(dir.path(), "setup", request, Some(out))
            .await
            .unwrap();
        loop {
            let event = timeout(Duration::from_secs(180), rx.recv())
                .await
                .unwrap()
                .unwrap();
            if event["type"] == "exit" {
                assert_eq!(event["code"], 0, "{event}");
                break;
            }
            eprintln!("{}", event["text"]);
        }
        assert!(home.join(file).is_file());
        if package == "node" {
            assert!(home.join("node_modules/tsx/dist/loader.mjs").is_file());
        }
    }
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}
