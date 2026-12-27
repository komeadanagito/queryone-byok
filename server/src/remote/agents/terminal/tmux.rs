//! Matches a Codex rollout to a foreground tmux pane independently of the terminal emulator.
use super::{foreground, AgentKind, Command};
use std::path::PathBuf;

pub(super) fn owner(id: &str, files: &str, panes: &str, processes: &str) -> Option<(u32, String)> {
    uuid::Uuid::parse_str(id).ok()?;
    let mut pid = None;
    let mut found = None;
    for line in files.lines() {
        if let Some(value) = line.strip_prefix('p') {
            pid = value.parse::<u32>().ok();
            continue;
        }
        let Some(path) = line.strip_prefix('n') else {
            continue;
        };
        let Some(name) = path
            .rsplit('/')
            .next()?
            .strip_prefix("rollout-")
            .and_then(|s| s.strip_suffix(".jsonl"))
        else {
            continue;
        };
        if !path.contains("/sessions/") || !name.split('_').next()?.ends_with(&format!("-{id}")) {
            continue;
        }
        if found.replace(pid?).is_some() {
            return None;
        }
    }
    let pid = found?;
    let line = processes
        .lines()
        .find(|s| s.split_whitespace().next() == Some(pid.to_string().as_str()))?;
    let mut fields = line.split_whitespace().skip(1);
    let tty = fields.next()?;
    if !foreground(AgentKind::Codex, &fields.collect::<Vec<_>>().join(" ")) {
        return None;
    }
    let mut matches = panes.lines().filter_map(|line| {
        let (pane, path) = line.split_once(' ')?;
        (path.strip_prefix("/dev/") == Some(tty) && pane.strip_prefix('%')?.parse::<u32>().is_ok())
            .then_some(pane)
    });
    let pane = matches.next()?;
    matches.next().is_none().then(|| (pid, pane.to_owned()))
}

async fn output(mut cmd: Command) -> Option<String> {
    let out = cmd.kill_on_drop(true).output().await.ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

pub(super) async fn resolve(id: &str) -> Option<(u32, String, PathBuf)> {
    let exe = crate::local_app::cli_tools::resolve_executable("tmux")?;
    let mut cmd = Command::new(&exe);
    cmd.args(["list-panes", "-a", "-F", "#{pane_id} #{pane_tty}"]);
    let panes = output(cmd).await?;
    let mut files = Command::new("/usr/sbin/lsof");
    files.args(["-nP", "-c", "codex", "-Fpn"]);
    let mut ps = Command::new("/bin/ps");
    ps.args(["-axo", "pid=,tty=,pgid=,tpgid=,comm="]);
    let (files, processes) = tokio::join!(output(files), output(ps));
    let (pid, pane) = owner(id, &files?, &panes, &processes?)?;
    Some((pid, pane, exe))
}

pub(super) fn empty_prompt(frame: &str) -> bool {
    let Some((_, tail)) = frame.rsplit_once("› ") else {
        return false;
    };
    let text = tail.lines().next().unwrap_or_default().trim_end();
    [
        "Ask Codex to do anything",
        "Try \"",
        "Explain this codebase",
        "Write tests for ",
        "Implement ",
        "Find and fix a bug in ",
        "Summarize recent commits",
        "Improve documentation in ",
    ]
    .iter()
    .any(|hint| text.starts_with(hint))
        && super::draft_suffix(frame, text, text) == Some("")
}
