//! Publishes official quota windows to the sidebar and paired clients.
use cursor_server::local_app::{
    agent_quota::fetch_provider_quota,
    agents::{AgentId, StoredAgentConfig},
};
use cursor_server::remote::{HudQuota as Snapshot, HudWindow as Window, RemoteControl};
use std::time::Duration;
use tauri::{AppHandle, Manager};

pub(super) fn start(app: &AppHandle) -> tauri::Result<()> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(12))
        .build()
        .map_err(std::io::Error::other)?;
    for id in [AgentId::Codex, AgentId::ClaudeCode, AgentId::Antigravity] {
        let app = app.clone();
        let client = client.clone();
        tauri::async_runtime::spawn(async move {
            let config = StoredAgentConfig::default_for(id);
            let Some(provider) = config.providers.iter().find(|p| p.is_official) else {
                return;
            };
            loop {
                let data = fetch_provider_quota(&client, id, provider).await;
                let snapshot = Snapshot {
                    status: data.status,
                    windows: data
                        .windows
                        .into_iter()
                        .map(|w| Window {
                            label: w.label,
                            reset_at: w.reset_at,
                            remaining: w.remaining_percent.ceil().clamp(0., 100.) as u8,
                        })
                        .collect(),
                };
                app.state::<RemoteControl>()
                    .publish_quota(id.as_str(), snapshot);
                tokio::time::sleep(Duration::from_secs(300)).await;
            }
        });
    }
    Ok(())
}
