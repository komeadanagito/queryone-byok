//! Starts local DAP adapters and multiplexes Node child targets on their owner's loopback socket.
use crate::{
    process::{Input, Mode},
    protocol, runtime,
    tools::bin,
    Output, Project,
};
use serde::Deserialize;
use serde_json::json;
use std::{collections::HashMap, path::Path, time::Duration};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, BufReader},
    net::TcpStream,
    process::{ChildStdout, Command},
    sync::mpsc,
    time::timeout,
};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Adapter {
    Python,
    Node,
    Lldb,
    Go,
}

impl Adapter {
    pub fn mode(self) -> Mode {
        match self {
            Self::Node | Self::Go => Mode::Socket,
            Self::Python | Self::Lldb => Mode::Framed,
        }
    }

    pub fn command(self, home: &Path, project: &Project) -> Command {
        let mut cmd = match self {
            Self::Python => {
                let mut cmd = runtime::python(project);
                runtime::python_tools(&mut cmd, home);
                cmd.args(["-m", "debugpy.adapter"]);
                cmd
            }
            Self::Node => {
                let mut cmd = Command::new("node");
                cmd.arg(home.join("js-debug/src/dapDebugServer.js"))
                    .args(["0", "127.0.0.1"]);
                cmd
            }
            Self::Lldb => runtime::llvm("lldb-dap"),
            Self::Go => {
                let installed = home.join("go").join(bin("dlv"));
                let mut cmd = Command::new(if installed.is_file() {
                    installed
                } else {
                    "dlv".into()
                });
                cmd.args(["dap", "--listen=127.0.0.1:0"]);
                cmd
            }
        };
        cmd.current_dir(project.root());
        cmd
    }
}

fn port(line: &str) -> Result<u16, String> {
    let value = line
        .trim()
        .strip_prefix("Debug server listening at 127.0.0.1:")
        .or_else(|| {
            line.trim()
                .strip_prefix("DAP server listening at: 127.0.0.1:")
        });
    value
        .and_then(|v| v.parse::<u16>().ok())
        .filter(|p| *p != 0)
        .ok_or_else(|| {
            format!(
                "Debug adapter did not announce a loopback endpoint: {}",
                line.trim()
            )
        })
}

async fn sockets(
    stdout: ChildStdout,
    mut queue: mpsc::Receiver<Input>,
    send: Output,
    stop: CancellationToken,
) -> Result<(), String> {
    let mut stdout = BufReader::new(stdout);
    let mut address = String::new();
    timeout(
        Duration::from_secs(15),
        (&mut stdout).take(2048).read_line(&mut address),
    )
    .await
    .map_err(|_| "Debug adapter did not start in 15 seconds")?
    .map_err(|e| e.to_string())?;
    let port = port(&address)?;
    let mut sockets = HashMap::new();
    let mut readers = tokio::task::JoinSet::new();
    readers.spawn(crate::process::output(
        stdout,
        send.clone(),
        "stderr",
        stop.clone(),
    ));
    while let Some(Input { session, data }) = queue.recv().await {
        if session > 64 {
            return Err("Too many child debug sessions".into());
        }
        if let std::collections::hash_map::Entry::Vacant(entry) = sockets.entry(session) {
            let stream = TcpStream::connect((std::net::Ipv4Addr::LOCALHOST, port))
                .await
                .map_err(|e| format!("Open debug adapter: {e}"))?;
            let (incoming, outgoing) = stream.into_split();
            let output = send.clone();
            let closed = stop.clone();
            readers.spawn(async move {
                protocol::messages(incoming, output, closed.clone(), session).await;
                if session == 0 {
                    closed.cancel();
                }
            });
            entry.insert(outgoing);
        }
        let outgoing = sockets
            .get_mut(&session)
            .expect("initialized adapter socket");
        protocol::write(outgoing, &data)
            .await
            .map_err(|e| format!("Write debug session {session}: {e}"))?;
    }
    Ok(())
}
pub async fn bridge(
    stdout: ChildStdout,
    queue: mpsc::Receiver<Input>,
    send: Output,
    stop: CancellationToken,
) {
    let result = tokio::select! {
        _=stop.cancelled()=>return,
        result=sockets(stdout,queue,send.clone(),stop.clone())=>result,
    };
    if let Err(error) = result {
        send(json!({"type":"stderr","text":error}));
        stop.cancel();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_adapter_announced_loopback_ports_can_be_opened() {
        assert_eq!(
            port("Debug server listening at 127.0.0.1:1234\r\n").unwrap(),
            1234
        );
        assert_eq!(
            port("DAP server listening at: 127.0.0.1:51612\n").unwrap(),
            51612
        );
        assert!(port("Debug server listening at 0.0.0.0:421").is_err());
        assert!(port("error port: 4321").is_err());
        assert!(port("Debug server listening at 127.0.0.1:0").is_err());
    }
}
