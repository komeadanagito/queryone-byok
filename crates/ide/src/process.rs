//! Streams child output and stops the entire project process tree on cancellation.
use crate::{protocol, Output, Project};
use process_wrap::tokio::*;
use serde_json::{json, Value};
use std::process::Stdio;
use tokio::{
    io::{AsyncRead, AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::mpsc,
};
use tokio_util::sync::CancellationToken;

pub(crate) type Child = Box<dyn ChildWrapper>;
pub struct Input {
    pub data: String,
    pub session: u32,
}
#[derive(Clone, Copy)]
pub enum Mode {
    Text,
    Framed,
    Socket,
}

pub fn run(
    project: &Project,
    home: &std::path::Path,
    program: String,
    args: Vec<String>,
    cwd: Option<String>,
) -> Result<Child, String> {
    let dir = project.directory(cwd.as_deref())?;
    let mut command = crate::runtime::task(&dir, home, &program, &args);
    command.args(args).current_dir(dir.root());
    spawn(command)
}

pub fn spawn(mut command: Command) -> Result<Child, String> {
    let program = command
        .as_std()
        .get_program()
        .to_string_lossy()
        .into_owned();
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut wrapped = CommandWrap::from(command);
    #[cfg(windows)]
    wrapped.wrap(CreationFlags(0x08000000)).wrap(JobObject);
    #[cfg(unix)]
    wrapped.wrap(ProcessGroup::leader());
    wrapped
        .wrap(KillOnDrop)
        .spawn()
        .map_err(|e| format!("Start {program}: {e}"))
}

pub(crate) async fn output(
    mut stream: impl AsyncRead + Unpin,
    send: Output,
    kind: &str,
    stop: CancellationToken,
) {
    let mut bytes = [0u8; 8192];
    let mut start = 0;
    while let Ok(n) = stream.read(&mut bytes[start..]).await {
        let total = start + n;
        let end = match std::str::from_utf8(&bytes[..total]) {
            Err(e) if n > 0 && e.error_len().is_none() => e.valid_up_to(),
            _ => total,
        };
        if end > 0 && !send(json!({"type":kind,"text":String::from_utf8_lossy(&bytes[..end])})) {
            stop.cancel();
            break;
        }
        if n == 0 {
            break;
        }
        bytes.copy_within(end..total, 0);
        start = total - end;
    }
}

pub async fn supervise(
    mut child: Child,
    mut queue: mpsc::Receiver<Input>,
    send: Output,
    stop: CancellationToken,
    mode: Mode,
) -> Value {
    let mut stdin = child.stdin().take().expect("piped stdin");
    let stdout = child.stdout().take().expect("piped stdout");
    let stderr = child.stderr().take().expect("piped stderr");
    let (writer, out) = if matches!(mode, Mode::Socket) {
        let job = tokio::spawn(crate::debug::bridge(
            stdout,
            queue,
            send.clone(),
            stop.clone(),
        ));
        (None, job)
    } else {
        let framed = matches!(mode, Mode::Framed);
        let writer = tokio::spawn(async move {
            while let Some(Input { data, .. }) = queue.recv().await {
                let result = if framed {
                    protocol::write(&mut stdin, &data).await
                } else {
                    stdin.write_all(data.as_bytes()).await
                };
                if result.is_err() {
                    break;
                }
            }
        });
        let out = if framed {
            tokio::spawn(protocol::messages(stdout, send.clone(), stop.clone(), 0))
        } else {
            tokio::spawn(output(stdout, send.clone(), "stdout", stop.clone()))
        };
        (Some(writer), out)
    };
    let err = tokio::spawn(output(stderr, send.clone(), "stderr", stop.clone()));
    let status = tokio::select! {
        result=child.wait()=>result,
        _=stop.cancelled()=>{
            let _=child.start_kill();
            child.wait().await
        }
    };
    if let Some(writer) = writer {
        writer.abort();
    } else {
        out.abort();
    }
    let _ = tokio::join!(out, err);
    let stopped = stop.is_cancelled();
    match status {
        Ok(exit) => json!({"type":"exit","code":exit.code(),"stopped":stopped}),
        Err(error) => json!({"type":"exit","code":null,"stopped":stopped,"text":error.to_string()}),
    }
}
