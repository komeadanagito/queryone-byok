//! Delivers native IDE events only to the desktop window that started a local tool.
use queryone_ide::{Ide, Output, Request};
use serde_json::Value;
use std::{path::PathBuf, sync::Arc};
use tauri::ipc::JavaScriptChannelId;

#[tauri::command]
pub async fn workspace_ide(
    state: tauri::State<'_, Ide>,
    webview: tauri::Webview,
    root: PathBuf,
    id: String,
    request: Request,
    output: Option<JavaScriptChannelId>,
) -> Result<Value, String> {
    if webview.label() != "main" {
        return Err("Project services require the main IDE window".into());
    }
    let output = output.map(|id| {
        let channel = id.channel_on::<_, Value>(webview);
        Arc::new(move |message| channel.send(message).is_ok()) as Output
    });
    state.request(&root, &id, request, output).await
}
