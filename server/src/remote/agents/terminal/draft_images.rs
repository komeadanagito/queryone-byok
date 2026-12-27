//! Reads recent Codex paste events only for the process and thread owning the visible draft.
use sqlx::{sqlite::SqliteConnectOptions, Connection, SqliteConnection};
use std::path::Path;

pub(super) fn count(frame: &str) -> usize {
    let Some(tail) = super::visible_prompt(frame) else {
        return 0;
    };
    let n = tail.matches("[Image #").count();
    if n > 8 || !(1..=n).all(|i| tail.contains(&format!("[Image #{i}]"))) {
        return 0;
    }
    n
}

async fn paths(db: &Path, pid: u32, id: &str, n: usize) -> Option<Vec<String>> {
    let options = SqliteConnectOptions::new()
        .filename(db)
        .read_only(true)
        .busy_timeout(std::time::Duration::from_millis(100));
    let mut conn = SqliteConnection::connect_with(&options).await.ok()?;
    let process:String=sqlx::query_scalar("SELECT process_uuid FROM logs WHERE thread_id=? AND process_uuid GLOB ? ORDER BY ts DESC,ts_nanos DESC,id DESC LIMIT 1")
        .bind(id).bind(format!("pid:{pid}:*")).fetch_optional(&mut conn).await.ok()??;
    let mut paths:Vec<String>=sqlx::query_scalar("SELECT substr(feedback_log_body,5) FROM logs WHERE process_uuid=? AND ts>=unixepoch()-1800 AND target='codex_tui::bottom_pane::chat_composer::paste_input' AND feedback_log_body LIKE 'OK: %' AND id>coalesce((SELECT max(id) FROM logs WHERE process_uuid=? AND ts>=unixepoch()-1800 AND target='codex_app_server::outgoing_message' AND feedback_log_body LIKE 'app-server event: turn/started%'),0) ORDER BY id DESC LIMIT ?")
        .bind(&process).bind(&process).bind(n as i64+2).fetch_all(&mut conn).await.ok()?;
    paths.reverse();
    (paths.len() == n || paths.len() == n + 1).then_some(paths)
}

fn draft_bytes(paths: &[String], n: usize) -> Option<Vec<Vec<u8>>> {
    let mut images = paths
        .iter()
        .map(|p| super::super::codex::clipboard_image(p))
        .collect::<Option<Vec<_>>>()?;
    // A re-paste after deletion can leave two identical events for one slot.
    // Never collapse intentional repeats or choose between different images.
    if images.len() == n + 1 {
        let mut repeats = images
            .windows(2)
            .enumerate()
            .filter(|(_, pair)| pair[0] == pair[1]);
        let index = repeats.next()?.0;
        if repeats.next().is_some() {
            return None;
        }
        images.remove(index);
    }
    (images.len() == n).then_some(images)
}

pub(super) async fn previews(frame: &str, pid: u32, id: &str) -> Option<Vec<String>> {
    let n = count(frame);
    if n == 0 {
        return None;
    }
    let home = std::env::var_os("CODEX_HOME")
        .map(std::path::PathBuf::from)
        .or_else(|| dirs::home_dir().map(|p| p.join(".codex")))?;
    let paths = paths(&home.join("logs_2.sqlite"), pid, id, n).await?;
    let mut result = Vec::new();
    let images = tokio::task::spawn_blocking(move || draft_bytes(&paths, n))
        .await
        .ok()??;
    for bytes in images {
        result.push(crate::remote::images::preview(bytes.into()).await.ok()?);
    }
    Some(result)
}

#[test]
fn repeated_paste_keeps_numbered_previews_without_guessing_between_distinct_images() {
    let files: Vec<_> = [1, 2, 2, 3]
        .into_iter()
        .map(|n| {
            let file = tempfile::Builder::new()
                .prefix("clipboard-")
                .suffix(".png")
                .tempfile()
                .unwrap();
            image::DynamicImage::new_rgb8(n, 1)
                .write_to(file.as_file(), image::ImageFormat::Png)
                .unwrap();
            file
        })
        .collect();
    let paths: Vec<_> = files
        .iter()
        .map(|f| f.path().to_str().unwrap().to_owned())
        .collect();
    let images = draft_bytes(&paths, 3).unwrap();
    assert_eq!(images.len(), 3);
    assert_eq!(images[2], std::fs::read(files[3].path()).unwrap());
    assert_eq!(draft_bytes(&paths, 4).unwrap().len(), 4);
    assert!(draft_bytes(&paths, 2).is_none());
}
