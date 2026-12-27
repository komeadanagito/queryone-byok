//! Restores recent terminal uploads without opening paths supplied by transcript text.
use parking_lot::Mutex;
use std::{collections::VecDeque, path::Path, sync::Arc};

struct Sent {
    session: String,
    path: String,
    bytes: Arc<[u8]>,
}

static RECENT: Mutex<VecDeque<Sent>> = Mutex::new(VecDeque::new());

pub(in crate::remote::agents) fn remember(session: &str, path: &Path, bytes: &[u8]) {
    let mut recent = RECENT.lock();
    recent.push_back(Sent {
        session: session.into(),
        path: path.to_string_lossy().into_owned(),
        bytes: bytes.into(),
    });
    while recent.len() > 16
        || recent.iter().map(|s| s.bytes.len()).sum::<usize>() > 16 * 1024 * 1024
    {
        recent.pop_front();
    }
}

type Preview = Option<Arc<[u8]>>;

pub(in crate::remote::agents) fn split<'a>(
    session: &str,
    text: &'a str,
) -> (&'a str, Vec<Preview>) {
    let mut body = text;
    let mut paths = Vec::new();
    for line in text.lines().rev().take(4) {
        let Some((n, path)) = line
            .strip_prefix("[Image #")
            .and_then(|s| s.split_once("] "))
        else {
            break;
        };
        let file = Path::new(path);
        let Some(dir) = file.parent() else { break };
        if !matches!(n, "1" | "2" | "3" | "4")
            || !matches!(
                file.extension().and_then(|s| s.to_str()),
                Some("png" | "jpg")
            )
            || file.file_stem().and_then(|s| s.to_str()) != Some(&format!("image-{n}"))
            || dir.parent() != Some(std::env::temp_dir().as_path())
            || !dir
                .file_name()
                .is_some_and(|s| s.to_string_lossy().starts_with(".tmp"))
        {
            break;
        }
        paths.push((n, path));
        body = body
            .strip_suffix(line)
            .unwrap_or(body)
            .trim_end_matches('\n');
    }
    if paths.is_empty()
        || paths
            .iter()
            .rev()
            .enumerate()
            .any(|(i, (n, _))| *n != (i + 1).to_string())
    {
        return (text, Vec::new());
    }
    let recent = RECENT.lock();
    (
        body,
        paths
            .iter()
            .rev()
            .map(|(_, path)| {
                recent
                    .iter()
                    .find(|s| s.session == session && s.path == *path)
                    .map(|s| s.bytes.clone())
            })
            .collect(),
    )
}
