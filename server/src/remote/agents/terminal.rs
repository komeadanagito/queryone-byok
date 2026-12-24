//! Resolves a live cmux agent session before delivering a desktop prompt.
use super::AgentKind;

use crate::{Error, Result};
use std::{process::Stdio, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command};

const CMUX: &str = "/Applications/cmux.app/Contents/Resources/bin/cmux";

// Saved hook records can outlive the terminal. Require the same live PID
// beneath both the exact session tag and a unique terminal surface.
fn surface(kind: AgentKind, id: &str, tree: &str) -> Option<String> {
    let agent = match kind {
        AgentKind::Codex => "codex",
        AgentKind::ClaudeCode => "claude",
        AgentKind::Antigravity => "antigravity",
    };
    let tag = format!(":tag:{agent}.{id}");
    let rows = tree.lines().filter_map(|line| {
        let mut columns = line.split('\t').skip(3);
        if columns.next()? != "process" {
            return None;
        }
        Some((columns.next()?.parse::<u32>().ok()?, columns.next()?))
    });
    let mut owners = rows.clone().filter(|(_, parent)| parent.ends_with(&tag));
    let (pid, _) = owners.next()?;
    if owners.next().is_some() {
        return None;
    }
    let mut targets = rows.filter(|(p, parent)| *p == pid && uuid::Uuid::parse_str(parent).is_ok());
    let (_, target) = targets.next()?;
    targets.next().is_none().then(|| target.to_owned())
}

fn attachment(
    dir: &std::path::Path,
    index: usize,
    mime: &str,
    bytes: &[u8],
) -> std::io::Result<std::path::PathBuf> {
    let ext = if mime == "image/png" { "png" } else { "jpg" };
    let path = dir.join(format!("image-{index}.{ext}"));
    std::fs::write(&path, bytes)?;
    Ok(path)
}

pub(in crate::remote) async fn send(
    kind: AgentKind,
    id: &str,
    text: &str,
    images: &[std::sync::Arc<crate::remote::images::Image>],
) -> Result<bool> {
    tokio::time::timeout(Duration::from_secs(5), async {
        let Ok(top) = Command::new(CMUX)
            .args([
                "--id-format",
                "uuids",
                "top",
                "--all",
                "--processes",
                "--format",
                "tsv",
            ])
            .kill_on_drop(true)
            .output()
            .await
        else {
            return Ok(false);
        };
        let Some(target) = surface(kind, id, &String::from_utf8_lossy(&top.stdout))
            .filter(|_| top.status.success())
        else {
            return Ok(false);
        };
        let mut prompt = text.to_owned();
        let lease = if images.is_empty() {
            None
        } else {
            let dir = tempfile::tempdir()
                .map_err(|_| Error::Provider("cmux image directory unavailable".into()))?;
            for (index, image) in images.iter().enumerate() {
                let path = attachment(dir.path(), index + 1, image.mime(), image.bytes())
                    .map_err(|_| Error::Provider("cmux image write failed".into()))?;
                prompt.push_str(&format!("\n[Image #{}] {}", index + 1, path.display()));
            }
            Some(dir)
        };
        // Hook delivery never types into a shell or overwrites an unfinished prompt.
        let mut child = Command::new(CMUX)
            .args([
                "agent", "message", &target, "--from", "QueryOne", "--json", "-",
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(|_| Error::Provider("cmux message process failed to start".into()))?;
        let mut input = child
            .stdin
            .take()
            .ok_or_else(|| Error::Provider("cmux message input unavailable".into()))?;
        input
            .write_all(prompt.as_bytes())
            .await
            .map_err(|_| Error::Provider("cmux message input failed".into()))?;
        drop(input);
        if !child.wait().await.is_ok_and(|s| s.success()) {
            return Err(Error::Provider(
                "cmux did not confirm message delivery".into(),
            ));
        }
        if let Some(dir) = lease {
            // The hook reads the paths asynchronously after cmux accepts the message.
            tokio::spawn(async move {
                tokio::time::sleep(Duration::from_secs(3600)).await;
                drop(dir);
            });
        }
        Ok(true)
    })
    .await
    .map_err(|_| {
        Error::Provider("cmux message timed out; check the terminal before retrying".into())
    })?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn terminal_messages_require_a_unique_live_process_for_the_exact_thread() {
        let target = "07E5160E-2539-4E43-9D0B-4F86758BFED0";
        let tree = format!(
            "0\t1\t1\tprocess\t42\tw:tag:codex.abc\tcodex\n0\t1\t1\tprocess\t42\t{target}\tcodex"
        );
        assert_eq!(
            surface(AgentKind::Codex, "abc", &tree).as_deref(),
            Some(target)
        );
        assert_eq!(surface(AgentKind::ClaudeCode, "abc", &tree), None);
        assert_eq!(surface(AgentKind::Codex, "ab", &tree), None);
        assert_eq!(
            surface(AgentKind::Codex, "abc", &tree.replace("42\tw", "43\tw")),
            None
        );
        assert_eq!(
            surface(
                AgentKind::Codex,
                "abc",
                &format!(
                    "{tree}\n0\t1\t1\tprocess\t42\t{}\tcodex",
                    uuid::Uuid::new_v4()
                )
            ),
            None
        );
    }
}

#[test]
fn terminal_attachment_is_readable_until_the_delivery_lease_ends() {
    let dir = tempfile::tempdir().unwrap();
    let path = attachment(dir.path(), 1, "image/png", b"picture").unwrap();
    assert_eq!(std::fs::read(&path).unwrap(), b"picture");
    drop(dir);
    assert!(!path.exists());
}
