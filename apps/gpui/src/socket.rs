//! Keeps network reads and JSON decoding off the GPUI thread.
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader},
    net::SocketAddr,
    process::{Child, Command, Stdio},
};
use std::{net::TcpStream, sync::mpsc, time::Duration};

fn service() -> std::io::Result<(SocketAddr, Child)> {
    let exe = std::env::current_exe()?;
    let path = std::env::var_os("QUERYONE_GPUI_SERVICE")
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| exe.with_file_name("queryone-gpui-service"));
    let mut child = Command::new(path)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()?;
    let mut line = String::new();
    BufReader::new(child.stdout.take().unwrap()).read_line(&mut line)?;
    if let Ok(addr) = line.trim().parse::<SocketAddr>()
        && addr.ip().is_loopback()
    {
        return Ok((addr, child));
    }
    drop(child.stdin.take());
    let _ = child.wait();
    Err(std::io::Error::other("本机服务未返回有效地址"))
}
use tungstenite::{Message, client::IntoClientRequest};

pub fn connect() -> (mpsc::Sender<Value>, async_channel::Receiver<Value>) {
    let (tx, rx) = mpsc::channel::<Value>();
    let (out, events) = async_channel::bounded(64);
    std::thread::spawn(move || {
        while !out.is_closed() {
            match service() {
                Ok((host, mut child)) => {
                    if let Err(e) = run(host, &rx, &out) {
                        eprintln!("QueryOne: {e}");
                    }
                    drop(child.stdin.take());
                    let _ = child.wait();
                }
                Err(e) => eprintln!("QueryOne: {e}"),
            }
            if out.send_blocking(json!({"type":"disconnect"})).is_err() {
                break;
            }
            std::thread::sleep(Duration::from_secs(2));
            while rx.try_recv().is_ok() {}
        }
    });
    (tx, events)
}
fn run(
    host: SocketAddr,
    rx: &mpsc::Receiver<Value>,
    out: &async_channel::Sender<Value>,
) -> Result<(), Box<dyn std::error::Error>> {
    let mut request =
        format!("ws://{host}/__byok-api__/api/remote/agent/ws").into_client_request()?;
    request
        .headers_mut()
        .insert("Origin", format!("http://{host}").parse()?);
    let stream = TcpStream::connect(host)?;
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(5)))?;
    let (mut ws, _) = tungstenite::client(request, stream)?;
    ws.get_mut()
        .set_read_timeout(Some(Duration::from_millis(75)))?;
    let mut ping = std::time::Instant::now();
    while !out.is_closed() {
        for cmd in rx.try_iter() {
            ws.send(Message::Text(cmd.to_string().into()))?;
        }
        if ping.elapsed() > Duration::from_secs(15) {
            ws.send(Message::Ping(Default::default()))?;
            ping = std::time::Instant::now();
        }
        match ws.read() {
            Ok(Message::Text(data)) => out.send_blocking(serde_json::from_str(&data)?)?,
            Ok(_) => {}
            Err(tungstenite::Error::Io(e))
                if matches!(
                    e.kind(),
                    std::io::ErrorKind::WouldBlock | std::io::ErrorKind::TimedOut
                ) => {}
            Err(e) => return Err(e.into()),
        }
    }
    Ok(())
}
#[cfg(test)]
#[test]
#[ignore = "requires the local QueryOne service with a conversation"]
fn reads_a_real_conversation_without_sending() {
    let (tx, events) = connect();
    let mut sent = false;
    let deadline = std::time::Instant::now() + Duration::from_secs(15);
    while std::time::Instant::now() < deadline {
        let Ok(m) = events.try_recv() else {
            std::thread::sleep(Duration::from_millis(10));
            continue;
        };
        assert_ne!(m["type"], "disconnect");
        if !sent && m["type"] == "overview" {
            let chats = m["workspaces"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|w| w["chats"].as_array().unwrap())
                .collect::<Vec<_>>();
            println!("chats {}", chats.len());
            let selected = chats
                .iter()
                .max_by_key(|c| c["updatedAt"].as_u64())
                .unwrap();
            tx.send(json!({"attach":selected["id"]})).unwrap();
            sent = true;
        }
        if m["type"] == "chat" && m["rows"].as_array().is_some_and(|r| !r.is_empty()) {
            let rows = m["rows"].as_array().unwrap();
            println!(
                "rows {} with text {}",
                rows.len(),
                rows.iter().filter(|r| r["text"].is_string()).count()
            );
            assert!(m["session"].is_string());
            return;
        }
    }
    panic!("missing chat")
}
