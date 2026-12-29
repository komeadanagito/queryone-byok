//! Discovers the desktop service or runs it until the native window process exits.
use cursor_server::{store::Store, App, Config};
use std::{io::Read, time::Duration};
use tokio_util::sync::CancellationToken;

#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let config = Config::desktop()?;
    let dir = cursor_server::config::managed_data_dir()?;
    std::fs::create_dir_all(&dir)?;
    let lock = std::fs::File::create(dir.join("gpui-start.lock"))?;
    lock.lock()?;
    if let Some(port) = Store::desktop_service_port(&config.database_url).await? {
        let addr = format!("127.0.0.1:{port}");
        let response = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .timeout(Duration::from_secs(4))
            .build()?
            .get(format!("http://{addr}/__byok-api__/api/remote"))
            .send()
            .await;
        match response {
            Ok(response) => {
                let status = response
                    .error_for_status()?
                    .json::<serde_json::Value>()
                    .await?;
                if !status["enabled"].is_boolean() || !status["agents"].is_array() {
                    return Err("saved port is not a QueryOne service".into());
                }
                println!("{addr}");
                return Ok(());
            }
            Err(e) if e.is_connect() => (),
            Err(e) => return Err(e.into()),
        }
    }
    let app = App::new(config).await?;
    let listeners = app.bind().await?;
    println!("{}", listeners.local_addr()?);
    drop(lock);
    let shutdown = CancellationToken::new();
    let cancel = shutdown.clone();
    std::thread::spawn(move || {
        let _ = std::io::stdin().read(&mut [0]);
        cancel.cancel();
    });
    app.serve_on(listeners, shutdown).await?;
    Ok(())
}
