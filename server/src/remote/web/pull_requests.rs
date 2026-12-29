//! Resolves the desktop project’s review host and lists GitHub pull requests.
use super::git;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{path::Path, process::Stdio, time::Duration};
use tokio::process::Command;

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum State {
    Open,
    Closed,
    Merged,
    All,
}

#[derive(Debug, PartialEq)]
enum Repository<'a> {
    GitHub(&'a str),
    Codeup(&'a str),
}

fn repository(remote: &str) -> Option<Repository<'_>> {
    let (host, path) = if let Some(scp) = remote.strip_prefix("git@") {
        scp.split_once(':')?
    } else {
        let url = remote
            .strip_prefix("https://")
            .or_else(|| remote.strip_prefix("ssh://"))?;
        let (authority, path) = url.split_once('/')?;
        (authority.rsplit('@').next()?, path)
    };
    let path = path.trim_end_matches('/');
    let slug = path.strip_suffix(".git").unwrap_or(path);
    let valid = |part: &str| {
        !matches!(part, "" | "." | "..")
            && part
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
    };
    if !slug.contains('/') || !slug.split('/').all(valid) {
        return None;
    }
    match host.to_ascii_lowercase().as_str() {
        "github.com" | "github.com:22" | "github.com:443" | "ssh.github.com:443"
            if slug.split('/').count() == 2 =>
        {
            Some(Repository::GitHub(slug))
        }
        "codeup.aliyun.com" | "codeup.aliyun.com:22" | "codeup.aliyun.com:443" => {
            Some(Repository::Codeup(slug))
        }
        _ => None,
    }
}

pub(super) async fn list(root: &Path, state: State) -> Value {
    let names = git::run_git_checked(root, &["remote"])
        .await
        .unwrap_or_default();
    let mut remotes: Vec<_> = names.lines().filter(|name| !name.is_empty()).collect();
    remotes.sort_by_key(|name| *name != "origin");
    for name in &remotes {
        let Ok(url) = git::run_git_checked(root, &["remote", "get-url", "--", name]).await else {
            continue;
        };
        match repository(url.trim()) {
            Some(Repository::GitHub(repo)) => return github(repo, state).await,
            Some(Repository::Codeup(repo)) => {
                return json!({"type":"git_pull_requests","provider":"codeup","repo":repo})
            }
            None => {}
        }
    }
    let problem = if remotes.is_empty() {
        "no_remote"
    } else {
        "unsupported_remote"
    };
    json!({"type":"git_pull_requests","problem":problem})
}

async fn github(repo: &str, state: State) -> Value {
    let state = match state {
        State::Open => "open",
        State::Closed => "closed",
        State::Merged => "merged",
        State::All => "all",
    };
    let problem = |reason: &str| json!({"type":"git_pull_requests","provider":"github","repo":repo,"problem":reason});
    // Pin the host and return only the metadata the tool window displays.
    let mut command = Command::new("gh");
    command
        .args(["pr", "list", "--repo", &format!("github.com/{repo}"), "--state", state,
            "--limit", "100", "--json", "number,title,author,state,isDraft,labels,reviewDecision",
            "--jq", "map({number,title,author:(.author.login // \"\"),state,draft:.isDraft,labels:[.labels[].name],review:.reviewDecision})"])
        .env("GH_PROMPT_DISABLED", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .stdin(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    let output = match tokio::time::timeout(Duration::from_secs(10), command.output()).await {
        Ok(Ok(output)) => output,
        Ok(Err(e)) if e.kind() == std::io::ErrorKind::NotFound => return problem("missing_cli"),
        _ => return problem("failed"),
    };
    if !output.status.success() {
        return problem(if output.status.code() == Some(4) {
            "login"
        } else {
            "failed"
        });
    }
    match serde_json::from_slice::<Vec<Value>>(&output.stdout) {
        Ok(items) if output.stdout.len() <= git::MAX_DIFF_BYTES => {
            json!({"type":"git_pull_requests","provider":"github","repo":repo,"items":items})
        }
        _ => problem("failed"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_github_owner_and_repository_cross_the_desktop_boundary() {
        for url in [
            "https://github.com/acme/project.git",
            "git@github.com:acme/project.git",
            "ssh://git@github.com/acme/project/",
            "ssh://git@ssh.github.com:443/acme/project.git",
            "https://developer@github.com/acme/project.git",
        ] {
            assert_eq!(repository(url), Some(Repository::GitHub("acme/project")));
        }
        for url in [
            "https://example.com/acme/project",
            "https://github.com/acme/project/extra",
            "https://github.com/../project",
            "https://github.com/acme/project?extra",
            "https://github.com@example.com/acme/project",
            "https://github.com/a/../acme/project",
            "https://github.com/acme/project#branch",
            "/acme/project.git",
        ] {
            assert_eq!(repository(url), None);
        }
    }
}
