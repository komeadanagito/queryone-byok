//! Keeps LSP and DAP messages intact across fragmented process and socket reads.
use crate::Output;
use serde_json::json;
use std::io::{Error, ErrorKind, Result};
use tokio::io::{
    AsyncBufRead, AsyncBufReadExt, AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, BufReader,
};
use tokio_util::sync::CancellationToken;

const MAX_HEADER: u64 = 8192;
const MAX_BODY: usize = 32 * 1024 * 1024;

fn invalid(reason: &str) -> Error {
    Error::new(ErrorKind::InvalidData, reason)
}

async fn read(reader: &mut (impl AsyncBufRead + Unpin)) -> Result<Option<String>> {
    let mut length = None;
    let mut header = reader.take(MAX_HEADER);
    loop {
        let mut line = String::new();
        let n = header.read_line(&mut line).await?;
        if n == 0 && header.limit() == MAX_HEADER {
            return Ok(None);
        }
        if !line.ends_with('\n') {
            return Err(invalid("Truncated or oversized language protocol header"));
        }
        if line.trim().is_empty() {
            break;
        }
        if let Some((key, value)) = line.split_once(':') {
            if key.eq_ignore_ascii_case("Content-Length") {
                length = Some(
                    value
                        .trim()
                        .parse::<usize>()
                        .map_err(|_| invalid("Invalid protocol Content-Length"))?,
                );
            }
        }
    }
    let size = length
        .filter(|len| *len > 0 && *len <= MAX_BODY)
        .ok_or_else(|| invalid("Expected a protocol message of 1 byte to 32 MiB"))?;
    let mut bytes = vec![0; size];
    reader.read_exact(&mut bytes).await?;
    String::from_utf8(bytes)
        .map(Some)
        .map_err(|_| invalid("Protocol message must be UTF-8"))
}

pub async fn messages(
    stream: impl AsyncRead + Unpin,
    send: Output,
    stop: CancellationToken,
    session: u32,
) {
    let mut stream = BufReader::new(stream);
    loop {
        match read(&mut stream).await {
            Ok(Some(data)) => {
                if !send(json!({"type":"message","data":data,"session":session})) {
                    stop.cancel();
                    break;
                }
            }
            Ok(None) => break,
            Err(error) => {
                send(json!({"type":"stderr","text":error.to_string()}));
                stop.cancel();
                break;
            }
        }
    }
}

pub async fn write(stream: &mut (impl AsyncWrite + Unpin), body: &str) -> Result<()> {
    stream
        .write_all(format!("Content-Length: {}\r\n\r\n", body.len()).as_bytes())
        .await?;
    stream.write_all(body.as_bytes()).await?;
    stream.flush().await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn back_to_back_messages_keep_split_unicode_and_count_bytes() {
        let (mut writer, reader) = tokio::io::duplex(3);
        let first = r#"{"text":"🚀编程"}"#;
        let task = tokio::spawn(async move {
            write(&mut writer, first).await.unwrap();
            writer
                .write_all(b"Content-Type: application/json\r\ncontent-length: 2\r\n\r\n{}")
                .await
                .unwrap();
        });
        let mut stream = BufReader::new(reader);
        assert_eq!(read(&mut stream).await.unwrap().unwrap(), first);
        assert_eq!(read(&mut stream).await.unwrap().unwrap(), "{}");
        assert!(read(&mut stream).await.unwrap().is_none());
        task.await.unwrap();
    }

    #[tokio::test]
    async fn malformed_protocol_lengths_and_truncated_frames_never_reach_the_editor() {
        for data in [
            "Content-Length: 33554433\r\n\r\n",
            "Content-Length: 5\r\n\r\nabc",
            "\n",
            "Content-Length: a\r\n\r\n",
            &"x".repeat(10000),
        ] {
            assert!(read(&mut data.as_bytes()).await.is_err());
        }
    }
}
