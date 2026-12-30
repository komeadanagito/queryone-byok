//! Coalesces project file notifications so rebuilding a project cannot flood the webview.
use crate::{files::generated, Output, Project};
use notify::{Event, EventKind, RecursiveMode, Watcher};
use serde_json::json;
use std::{
    collections::BTreeSet,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
};
use tokio::{
    sync::mpsc,
    time::{sleep, Duration},
};
use tokio_util::sync::CancellationToken;

pub fn files(
    project: Project,
    stop: CancellationToken,
    output: Output,
) -> Result<impl std::future::Future<Output = ()>, String> {
    let (tx, mut rx) = mpsc::channel(512);
    let root = project.root().to_owned();
    let overflow = Arc::new(AtomicBool::new(false));
    let lost = overflow.clone();
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<Event>| {
        let Ok(event) = result else {
            let _ = tx.try_send(String::new());
            return;
        };
        if matches!(event.kind, EventKind::Access(_)) {
            return;
        }
        for path in event.paths {
            let Ok(name) = path.strip_prefix(&root) else {
                continue;
            };
            if name.iter().any(|part| generated(&part.to_string_lossy())) {
                continue;
            }
            if tx
                .try_send(name.to_string_lossy().replace('\\', "/"))
                .is_err()
            {
                lost.store(true, Ordering::Release);
            }
        }
    })
    .map_err(|e| e.to_string())?;
    watcher
        .watch(project.root(), RecursiveMode::Recursive)
        .map_err(|e| format!("Watch project: {e}"))?;
    Ok(async move {
        let _watcher = watcher;
        loop {
            let first = tokio::select! {
                _=stop.cancelled()=>break,
                name=rx.recv()=>match name {Some(path)=>path,None=>break}
            };
            sleep(Duration::from_millis(110)).await;
            let mut paths = BTreeSet::from([first]);
            for _ in 0..512 {
                let Ok(name) = rx.try_recv() else { break };
                paths.insert(name);
            }
            if overflow.swap(false, Ordering::AcqRel) || paths.contains("") {
                paths.clear();
            }
            let manifests =
                paths.is_empty() || paths.iter().any(|name| crate::runtime::is_manifest(name));
            if !output(json!({"type":"files","paths":paths,"manifests":manifests})) {
                break;
            }
        }
    })
}
