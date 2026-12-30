//! Runs the native project channel over stdin for browser tests in a disposable project.
use queryone_ide::{Ide, Output, Request};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    io::{self, BufRead, Write},
    path::PathBuf,
    sync::Arc,
};

#[derive(Deserialize)]
struct Call {
    seq: u64,
    id: String,
    request: Request,
}

fn emit(message: Value) -> bool {
    let mut stdout = io::stdout().lock();
    writeln!(stdout, "IDE {message}")
        .and_then(|_| stdout.flush())
        .is_ok()
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
#[ignore = "only run by the desktop browser harness with a temporary project"]
async fn browser_channel() {
    let root = PathBuf::from(
        std::env::var_os("QUERYONE_IDE_FIXTURE").expect("Missing browser test project"),
    );
    assert!(
        root.starts_with(std::env::temp_dir())
            && root
                .file_name()
                .unwrap()
                .to_string_lossy()
                .starts_with("q1-ide-")
    );
    let home =
        PathBuf::from(std::env::var_os("QUERYONE_IDE_HOME").expect("Missing tool directory"));
    let ide = Ide::new(home);
    emit(json!({"ready":true}));
    for line in io::stdin().lock().lines().map_while(Result::ok) {
        let Call { seq, id, request } = serde_json::from_str(&line).unwrap();
        let output: Output = Arc::new(move |event| emit(json!({"stream":seq,"event":event})));
        match ide.request(&root, &id, request, Some(output)).await {
            Ok(value) => emit(json!({"seq":seq,"value":value})),
            Err(message) => emit(json!({"seq":seq,"error":message})),
        };
    }
}
