//! Checks the desktop's IDE service lifecycle independently of Tauri.
use queryone_ide::{Ide, Output};
use serde_json::{json, Value};
use std::{path::Path, sync::Arc, time::Duration};
use tokio::sync::mpsc::{unbounded_channel, UnboundedReceiver};
use tokio::time::timeout;

fn channel() -> (Output, UnboundedReceiver<Value>) {
    let (tx, rx) = unbounded_channel();
    (Arc::new(move |value| tx.send(value).is_ok()), rx)
}

async fn event(rx: &mut UnboundedReceiver<Value>, kind: &str) -> Value {
    timeout(Duration::from_secs(7), async {
        while let Some(next) = rx.recv().await {
            if next["type"] == kind {
                return next;
            }
        }
        panic!("IDE channel closed before {kind}");
    })
    .await
    .unwrap()
}

async fn request(
    ide: &Ide,
    root: &Path,
    request: Value,
    output: Option<Output>,
) -> Result<Value, String> {
    ide.request(
        root,
        "test",
        serde_json::from_value(request).unwrap(),
        output,
    )
    .await
}

#[tokio::test]
async fn the_active_folder_uses_its_closest_manifest_and_inherits_the_workspace_package_manager() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let ide = Ide::new(root.join("tools"));
    std::fs::create_dir_all(root.join("apps/web/src")).unwrap();
    std::fs::write(root.join("Cargo.toml"), "[workspace]").unwrap();
    std::fs::write(root.join("pnpm-lock.yaml"), "").unwrap();
    std::fs::write(
        root.join("apps/web/package.json"),
        r#"{"scripts":{"test":"node --test"}}"#,
    )
    .unwrap();
    let info = request(
        &ide,
        root,
        json!({"type":"project","directory":"apps/web/src"}),
        None,
    )
    .await
    .unwrap();
    assert_eq!(info["cwd"], "apps/web");
    assert_eq!(info["package"]["scripts"]["test"], "node --test");
    assert!(info["manifests"]
        .as_array()
        .unwrap()
        .contains(&json!("pnpm-lock.yaml")));
    assert!(!info["manifests"]
        .as_array()
        .unwrap()
        .contains(&json!("Cargo.toml")));
    assert!(request(
        &ide,
        root,
        json!({"type":"project","directory":"../"}),
        None
    )
    .await
    .is_err());
}

#[tokio::test]
async fn typescript_uses_the_installed_project_loader_before_the_managed_copy() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let home = root.join("tool dir");
    let ide = Ide::new(home.clone());
    let query = json!({"type":"project"});
    let name = "node_modules/tsx/dist/loader.mjs";
    std::fs::create_dir_all(home.join("node_modules/tsx/dist")).unwrap();
    std::fs::write(home.join(name), "").unwrap();
    let info = request(&ide, root, query.clone(), None).await.unwrap();
    assert!(info["tsx"]
        .as_str()
        .is_some_and(|s| s.starts_with("file:///") && s.contains("tool%20dir")));
    std::fs::create_dir_all(root.join("node_modules/tsx")).unwrap();
    std::fs::write(root.join("node_modules/tsx/package.json"), "{}").unwrap();
    let info = request(&ide, root, query, None).await.unwrap();
    assert_eq!(info["tsx"], "tsx");
}

#[tokio::test]
async fn project_dependencies_distinguish_development_packages_and_omit_private_sources() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let ide = Ide::new(root.join("tools"));
    let cargo = r#"[dependencies]
serde = {version = "1.0", features = ["derive"]}
project = {git = "https://private.invalid/path"}
other = {workspace=true}
[dev-dependencies]
tempfile = "3"
"#;
    let python = r#"[project]
dependencies = ["flask>=3", "requests[security]>=2; python_version >= '3.10'", "local @ https://private.invalid/archive"]
[dependency-groups]
dev = ["pytest==9.2.0"]
"#;
    std::fs::write(root.join("Cargo.toml"), cargo).unwrap();
    std::fs::write(root.join("pyproject.toml"), python).unwrap();
    std::fs::write(
        root.join("requirements.txt"),
        "# ignored\n-r base.txt\n--extra-index-url https://private.invalid/index\nruff==0.17.8\n",
    )
    .unwrap();
    std::fs::write(root.join("go.mod"),"module example.test/hello\nrequire example.test/first v1.0.0\nrequire (\n  other.test/dependency v1.2.3 // indirect\n  example.test/second v2.1.0\n)\n").unwrap();
    let query = json!({"type":"project"});
    let info = request(&ide, root, query.clone(), None).await.unwrap();
    assert!(!info.to_string().contains("private.invalid"));
    let rows = info["dependencies"].as_array().expect("declared packages");
    for (tool, name, version, development) in [
        ("cargo", "serde", "1.0", false),
        ("cargo", "project", "git", false),
        ("cargo", "other", "workspace", false),
        ("cargo", "tempfile", "3", true),
        ("python", "flask", ">=3", false),
        ("python", "requests", ">=2", false),
        ("python", "pytest", "==9.2.0", true),
        ("python", "ruff", "==0.17.8", false),
        ("go", "example.test/first", "v1.0.0", false),
        ("go", "example.test/second", "v2.1.0", false),
    ] {
        assert!(
            rows.contains(
                &json!({"tool":tool,"name":name,"version":version,"development":development})
            ),
            "missing {name} from {rows:?}"
        );
    }
    assert!(!rows
        .iter()
        .any(|row| row["name"] == "other.test/dependency"));
    std::fs::write(root.join("Cargo.toml"), "[dependencies").unwrap();
    let info = request(&ide, root, query, None).await.unwrap();
    assert!(info["dependencies"]
        .as_array()
        .unwrap()
        .iter()
        .all(|row| row["tool"] != "cargo"));
}

#[tokio::test]
async fn cargo_targets_include_auto_discovered_binaries_and_explicit_entries_without_building() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let ide = Ide::new(root.join("tools"));
    std::fs::create_dir_all(root.join("src/bin/cli")).unwrap();
    for name in [
        "src/main.rs",
        "src/bin/cli/main.rs",
        "src/bin/api.rs",
        "src/bin/other.txt",
    ] {
        std::fs::write(root.join(name), "").unwrap();
    }
    let toml =
        "[package]\nname='project'\nversion='0.1.0'\n[[bin]]\nname='example'\npath='example.rs'";
    std::fs::write(root.join("Cargo.toml"), toml).unwrap();
    let info = request(&ide, root, json!({"type":"project"}), None)
        .await
        .unwrap();
    assert_eq!(
        info["cargoBins"],
        json!(["api", "cli", "example", "project"])
    );
    assert!(!root.join("target").exists());
    std::fs::write(
        root.join("Cargo.toml"),
        toml.replace("[package]", "[package]\nautobins=false"),
    )
    .unwrap();
    let info = request(&ide, root, json!({"type":"project"}), None)
        .await
        .unwrap();
    assert_eq!(info["cargoBins"], json!(["example"]));
}

#[tokio::test]
async fn completion_is_explicit_project_scoped_cancellable_and_never_reads_another_buffer() {
    let dir = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let ide = Ide::new(dir.path().join("tools"));
    let query =
        json!({"type":"complete","path":"index.ts","model":"hash","before":"let x = ","after":";"});
    assert!(request(&ide, dir.path(), query.clone(), None)
        .await
        .is_err());
    let started = Arc::new(tokio::sync::Notify::new());
    let signal = started.clone();
    let ide = ide.with_completion(move |input, stop| {
        let signal = signal.clone();
        async move {
            assert_eq!(input.before, "let x = ");
            assert_eq!(input.after, ";");
            if input.model == "hash" {
                signal.notify_one();
                stop.cancelled().await;
                return Err("cancelled".into());
            }
            Ok("42".into())
        }
    });
    let task = tokio::spawn({
        let ide = ide.clone();
        let path = dir.path().to_owned();
        let query = query.clone();
        async move { request(&ide, &path, query, None).await }
    });
    timeout(Duration::from_secs(3), started.notified())
        .await
        .unwrap();
    assert!(request(&ide, other.path(), json!({"type":"stop"}), None)
        .await
        .is_err());
    request(&ide, dir.path(), json!({"type":"stop"}), None)
        .await
        .unwrap();
    assert!(timeout(Duration::from_secs(3), task)
        .await
        .unwrap()
        .unwrap()
        .is_err());
    let mut next = query;
    next["model"] = json!("another");
    assert_eq!(request(&ide, dir.path(), next, None).await.unwrap(), "42");
}

#[tokio::test]
async fn a_running_task_reports_both_streams_before_its_exit_and_can_run_again() {
    let dir = tempfile::tempdir().unwrap();
    let ide = Ide::new(dir.path().join("tools"));
    for _ in 0..2 {
        let (out, mut rx) = channel();
        let (bin, args) = if cfg!(windows) {
            (
                "cmd.exe",
                vec!["/D", "/C", "echo hello & echo error 1>&2 & exit /b 13"],
            )
        } else {
            ("sh", vec!["-c", "echo hello; echo error >&2; exit 13"])
        };
        request(
            &ide,
            dir.path(),
            json!({"type":"run","program":bin,"args":args}),
            Some(out),
        )
        .await
        .unwrap();
        let mut output = String::new();
        loop {
            let next = timeout(Duration::from_secs(5), rx.recv())
                .await
                .unwrap()
                .unwrap();
            if next["type"] == "exit" {
                assert_eq!(next["code"], 13);
                break;
            }
            output.push_str(next["text"].as_str().unwrap());
        }
        assert!(
            output.contains("hello") && output.contains("error"),
            "{output}"
        );
    }
}

#[tokio::test]
async fn stopping_a_task_is_project_scoped_and_interrupts_the_process_tree() {
    let dir = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let ide = Ide::new(dir.path().join("tools"));
    let (out, mut rx) = channel();
    let (bin, args) = if cfg!(windows) {
        (
            "cmd.exe",
            vec!["/D", "/C", "echo ready & ping.exe -n 40 127.0.0.1 >NUL"],
        )
    } else {
        ("sh", vec!["-c", "echo ready; sleep 40"])
    };
    let run = json!({"type":"run","program":bin,"args":args});
    request(&ide, dir.path(), run.clone(), Some(out.clone()))
        .await
        .unwrap();
    event(&mut rx, "stdout").await;
    assert!(request(&ide, dir.path(), run, Some(out)).await.is_err());
    assert!(request(&ide, other.path(), json!({"type":"stop"}), None)
        .await
        .is_err());
    request(&ide, dir.path(), json!({"type":"stop"}), None)
        .await
        .unwrap();
    let result = event(&mut rx, "exit").await;
    assert_eq!(result["stopped"], true);
}

#[tokio::test]
async fn an_unavailable_program_does_not_leave_the_workspace_busy() {
    let dir = tempfile::tempdir().unwrap();
    let ide = Ide::new(dir.path().join("tools"));
    for _ in 0..2 {
        let result = request(
            &ide,
            dir.path(),
            json!({"type":"run","program":"queryone-nonexistent-command-404","args":[]}),
            Some(channel().0),
        )
        .await;
        assert!(result
            .unwrap_err()
            .contains("queryone-nonexistent-command-404"));
    }
}

#[tokio::test]
async fn a_watch_reports_changes_inside_the_project_and_can_be_released() {
    let dir = tempfile::tempdir().unwrap();
    let ide = Ide::new(dir.path().join("tools"));
    let (out, mut rx) = channel();
    request(&ide, dir.path(), json!({"type":"watch"}), Some(out))
        .await
        .unwrap();
    std::fs::write(dir.path().join("first.ts"), "one").unwrap();
    let message = event(&mut rx, "files").await;
    assert_eq!(message["paths"][0], "first.ts");
    request(&ide, dir.path(), json!({"type":"stop"}), None)
        .await
        .unwrap();
    timeout(Duration::from_secs(2), async {
        while rx.recv().await.is_some() {}
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn project_discovery_finds_manifests_and_reserves_different_build_targets_outside_the_source_tree(
) {
    let root = tempfile::tempdir().unwrap();
    let other = tempfile::tempdir().unwrap();
    let home = tempfile::tempdir().unwrap();
    let ide = Ide::new(home.path().to_owned());
    std::fs::write(
        root.path().join("package.json"),
        r#"{"scripts":{"test":"node --test"}}"#,
    )
    .unwrap();
    std::fs::write(root.path().join("not-a-manifest.js"), "").unwrap();
    let query = json!({"type":"project"});
    let info = request(&ide, root.path(), query.clone(), None)
        .await
        .unwrap();
    assert_eq!(info["manifests"], json!(["package.json"]));
    assert_eq!(info["package"]["scripts"]["test"], "node --test");
    assert!(Path::new(info["binary"].as_str().unwrap()).starts_with(home.path()));
    assert_ne!(
        request(&ide, other.path(), query, None).await.unwrap()["binary"],
        info["binary"]
    );
    assert_eq!(std::fs::read_dir(root.path()).unwrap().count(), 2);
}

#[tokio::test]
#[ignore = "requires npm and a working Python interpreter"]
async fn scripts_keep_arguments_with_spaces_and_can_read_interactive_input() {
    let root = tempfile::tempdir().unwrap();
    let ide = Ide::new(root.path().join("home"));
    std::fs::write(
        root.path().join("package.json"),
        r#"{"scripts":{"test":"node check.js"}}"#,
    )
    .unwrap();
    std::fs::write(root.path().join("check.js"), "console.log('passed test')").unwrap();
    for (bin, args) in [
        ("npm", vec!["run", "test"]),
        (
            "python",
            vec!["-c", "import sys; print(input()+sys.argv[1])", " test"],
        ),
    ] {
        let (out, mut rx) = channel();
        request(
            &ide,
            root.path(),
            json!({"type":"run","program":bin,"args":args}),
            Some(out),
        )
        .await
        .unwrap();
        if bin == "python" {
            request(
                &ide,
                root.path(),
                json!({"type":"write","data":"passed\n"}),
                None,
            )
            .await
            .unwrap();
        }
        let mut log = String::new();
        loop {
            let next = timeout(Duration::from_secs(12), rx.recv())
                .await
                .unwrap()
                .unwrap();
            if next["type"] == "exit" {
                assert_eq!(next["code"], 0, "{bin} {log}");
                assert!(log.contains("passed test"), "{bin}: {log}");
                break;
            }
            log.push_str(next["text"].as_str().unwrap());
        }
    }
}
