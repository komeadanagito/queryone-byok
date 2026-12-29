//! Inspects workspace Git status and diffs, and performs commit and push actions for remote sessions.
use std::{
    collections::BTreeMap,
    io::Write,
    path::{Component, Path, PathBuf},
    process::Output,
};

use serde::Serialize;
use tokio::process::Command;

use crate::{Error, Result};

/// Keeps diff payloads comfortably under the 256 KiB WebSocket frame limit.
pub(super) const MAX_DIFF_BYTES: usize = 128 * 1024;
const MAX_UNTRACKED_BYTES: usize = 64 * 1024;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct GitFileChange {
    pub path: String,
    #[serde(skip)]
    renamed_from: Option<String>,
    pub status: String,
    pub additions: usize,
    pub deletions: usize,
    pub untracked: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GitStatus {
    pub is_repo: bool,
    pub root: Option<String>,
    pub branch: Option<String>,
    pub ahead: usize,
    pub behind: usize,
    pub is_worktree: bool,
    pub files: Vec<GitFileChange>,
}

impl GitStatus {
    pub fn not_repo() -> Self {
        Self {
            is_repo: false,
            root: None,
            branch: None,
            ahead: 0,
            behind: 0,
            is_worktree: false,
            files: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct GitDiffResult {
    pub path: Option<String>,
    pub diff: String,
    pub truncated: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub(super) struct GitCommitResult {
    pub hash: String,
    pub summary: String,
    pub pushed: bool,
}

pub(super) async fn run_git(dir: &Path, args: &[&str]) -> Result<Output> {
    let mut cmd = Command::new("git");
    cmd.arg("-C")
        .arg(dir)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0");
    #[cfg(windows)]
    {
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd.output()
        .await
        .map_err(|error| Error::Config(format!("git command failed to spawn: {error}")))
}

pub(super) async fn run_git_checked(dir: &Path, args: &[&str]) -> Result<String> {
    let output = run_git(dir, args).await?;
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_owned();
        let stdout = String::from_utf8_lossy(&output.stdout).trim().to_owned();
        let detail = if !stderr.is_empty() { stderr } else { stdout };
        return Err(Error::Config(format!(
            "git {} failed: {}",
            args.first().copied().unwrap_or_default(),
            detail
        )));
    }
    Ok(String::from_utf8_lossy(&output.stdout).into_owned())
}

pub(super) async fn repo_root(dir: &Path) -> Option<PathBuf> {
    let out = run_git(dir, &["rev-parse", "--show-toplevel"]).await.ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_owned();
    if text.is_empty() {
        None
    } else {
        Some(PathBuf::from(text))
    }
}

pub(super) async fn is_linked_worktree(dir: &Path) -> bool {
    let git_dir = run_git(dir, &["rev-parse", "--git-dir"]).await.ok();
    let common_dir = run_git(dir, &["rev-parse", "--git-common-dir"]).await.ok();
    let (Some(g), Some(c)) = (git_dir, common_dir) else {
        return false;
    };
    if !g.status.success() || !c.status.success() {
        return false;
    }
    let resolve = |raw: &[u8]| {
        let s = String::from_utf8_lossy(raw).trim().to_owned();
        let p = PathBuf::from(&s);
        let full = if p.is_absolute() { p } else { dir.join(p) };
        std::fs::canonicalize(&full).unwrap_or(full)
    };
    resolve(&g.stdout) != resolve(&c.stdout)
}

pub(super) async fn has_head(dir: &Path) -> bool {
    run_git(dir, &["rev-parse", "--verify", "HEAD"])
        .await
        .is_ok_and(|out| out.status.success())
}

pub(super) async fn status(workspace: &Path) -> GitStatus {
    let Some(root) = repo_root(workspace).await else {
        return GitStatus::not_repo();
    };
    let is_worktree = is_linked_worktree(&root).await;
    let Ok(porcelain) = run_git_checked(
        &root,
        &["status", "--porcelain=v2", "--branch", "-uall", "-z"],
    )
    .await
    else {
        return GitStatus::not_repo();
    };

    let mut branch: Option<String> = None;
    let mut ahead = 0usize;
    let mut behind = 0usize;
    let mut files: Vec<GitFileChange> = Vec::new();

    // NUL separators preserve non-ASCII names and literal tabs all the way to commit.
    let mut records = porcelain.split_terminator('\0');
    while let Some(line) = records.next() {
        if let Some(rest) = line.strip_prefix("# branch.head ") {
            branch = Some(rest.trim().to_owned());
        } else if let Some(rest) = line.strip_prefix("# branch.ab ") {
            for token in rest.split_whitespace() {
                if let Some(n) = token.strip_prefix('+') {
                    ahead = n.parse().unwrap_or(0);
                } else if let Some(n) = token.strip_prefix('-') {
                    behind = n.parse().unwrap_or(0);
                }
            }
        } else if let Some(rest) = line.strip_prefix("1 ") {
            // `1 XY sub mH mI mW hH hI path`
            let mut parts = rest.splitn(8, ' ');
            let xy = parts.next().unwrap_or("..");
            if let Some(path) = parts.nth(6) {
                files.push(GitFileChange {
                    path: path.to_owned(),
                    renamed_from: None,
                    status: classify_xy(xy),
                    additions: 0,
                    deletions: 0,
                    untracked: false,
                });
            }
        } else if let Some(rest) = line.strip_prefix("2 ") {
            let mut parts = rest.splitn(9, ' ');
            let xy = parts.next().unwrap_or("R.");
            if let Some(path) = parts.nth(7) {
                let source = records.next();
                files.push(GitFileChange {
                    path: path.to_owned(),
                    renamed_from: source.filter(|_| xy.contains('R')).map(str::to_owned),
                    status: classify_xy(xy),
                    additions: 0,
                    deletions: 0,
                    untracked: false,
                });
            }
        } else if let Some(rest) = line.strip_prefix("u ") {
            // `u XY sub m1 m2 m3 mW h1 h2 h3 path`
            let mut parts = rest.splitn(10, ' ');
            if let Some(path) = parts.nth(9) {
                files.push(GitFileChange {
                    path: path.to_owned(),
                    renamed_from: None,
                    status: "U".into(),
                    additions: 0,
                    deletions: 0,
                    untracked: false,
                });
            }
        } else if let Some(path) = line.strip_prefix("? ") {
            let additions = count_untracked_lines(&root.join(path));
            files.push(GitFileChange {
                path: path.to_owned(),
                renamed_from: None,
                status: "?".into(),
                additions,
                deletions: 0,
                untracked: true,
            });
        }
    }

    let stats = collect_numstat(&root).await;
    for file in &mut files {
        if !file.untracked {
            if let Some((add, del)) = stats.get(&file.path) {
                file.additions = *add;
                file.deletions = *del;
            }
        }
    }

    GitStatus {
        is_repo: true,
        root: Some(root.to_string_lossy().into_owned()),
        branch,
        ahead,
        behind,
        is_worktree,
        files,
    }
}

fn classify_xy(xy: &str) -> String {
    let bytes = xy.as_bytes();
    let x = bytes.first().copied().unwrap_or(b'.') as char;
    let y = bytes.get(1).copied().unwrap_or(b'.') as char;
    if x == 'R' || y == 'R' {
        "R".into()
    } else if x == 'A' {
        "A".into()
    } else if x == 'D' || y == 'D' {
        "D".into()
    } else if x == 'M' || y == 'M' {
        "M".into()
    } else {
        xy.trim_matches('.').to_owned()
    }
}

async fn collect_numstat(root: &Path) -> BTreeMap<String, (usize, usize)> {
    let mut map = BTreeMap::new();
    let head = has_head(root).await;
    let args: &[&str] = if head {
        &["diff", "--numstat", "-z", "HEAD"]
    } else {
        &["diff", "--cached", "--numstat", "-z"]
    };
    if let Ok(out) = run_git_checked(root, args).await {
        parse_numstat(&out, &mut map);
    }
    if !head {
        if let Ok(out) = run_git_checked(root, &["diff", "--numstat", "-z"]).await {
            parse_numstat(&out, &mut map);
        }
    }
    map
}

fn parse_numstat(output: &str, out: &mut BTreeMap<String, (usize, usize)>) {
    let mut records = output.split_terminator('\0');
    while let Some(line) = records.next() {
        let mut parts = line.splitn(3, '\t');
        let Some(add_s) = parts.next() else { continue };
        let Some(del_s) = parts.next() else { continue };
        let Some(path) = parts.next() else { continue };
        let path = if path.is_empty() {
            let Some(new_name) = records.nth(1) else {
                break;
            };
            new_name
        } else {
            path
        };
        let add = add_s.parse::<usize>().unwrap_or(0);
        let del = del_s.parse::<usize>().unwrap_or(0);
        let entry = out.entry(path.to_owned()).or_insert((0, 0));
        entry.0 += add;
        entry.1 += del;
    }
}

fn count_untracked_lines(path: &Path) -> usize {
    let Ok(bytes) = std::fs::read(path) else {
        return 0;
    };
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return 0;
    }
    String::from_utf8_lossy(&bytes).lines().count()
}

fn validate_rel_path(path: &str) -> Result<&str> {
    if path.is_empty() || path.starts_with('/') || path.starts_with('\\') {
        return Err(Error::Config(format!("invalid relative git path: {path}")));
    }
    for component in Path::new(path).components() {
        match component {
            Component::Normal(_) | Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(Error::Config(format!(
                    "path escapes workspace root: {path}"
                )));
            }
        }
    }
    Ok(path)
}

fn format_untracked_diff(root: &Path, rel: &str) -> String {
    let full = root.join(rel);
    let Ok(bytes) = std::fs::read(&full) else {
        return String::new();
    };
    if bytes.iter().take(4096).any(|&b| b == 0) {
        return format!("diff --git a/{rel} b/{rel}\nnew file\nBinary file {rel}\n");
    }
    let slice = if bytes.len() > MAX_UNTRACKED_BYTES {
        &bytes[..MAX_UNTRACKED_BYTES]
    } else {
        &bytes[..]
    };
    let text = String::from_utf8_lossy(slice);
    let lines: Vec<&str> = text.lines().collect();
    let mut out = format!(
        "diff --git a/{rel} b/{rel}\nnew file mode 100644\n--- /dev/null\n+++ b/{rel}\n@@ -0,0 +1,{} @@\n",
        lines.len()
    );
    for line in lines {
        out.push('+');
        out.push_str(line);
        out.push('\n');
    }
    if bytes.len() > MAX_UNTRACKED_BYTES {
        out.push_str("... (file truncated)\n");
    }
    out
}

fn truncate_utf8(s: String, max_bytes: usize) -> (String, bool) {
    if s.len() <= max_bytes {
        return (s, false);
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    (s[..end].to_owned(), true)
}

pub(super) async fn diff(workspace: &Path, path: Option<&str>) -> Result<GitDiffResult> {
    let root = repo_root(workspace)
        .await
        .ok_or_else(|| Error::Config("workspace is not a git repository".into()))?;
    let has_head_commit = has_head(&root).await;

    let raw = if let Some(rel) = path {
        let rel = validate_rel_path(rel)?;
        let patch = if has_head_commit {
            run_git_checked(&root, &["--literal-pathspecs", "diff", "HEAD", "--", rel]).await?
        } else {
            let mut combined = run_git_checked(
                &root,
                &["--literal-pathspecs", "diff", "--cached", "--", rel],
            )
            .await?;
            let unstaged =
                run_git_checked(&root, &["--literal-pathspecs", "diff", "--", rel]).await?;
            combined.push_str(&unstaged);
            combined
        };
        if patch.is_empty()
            && !run_git(
                &root,
                &[
                    "--literal-pathspecs",
                    "ls-files",
                    "--error-unmatch",
                    "--",
                    rel,
                ],
            )
            .await?
            .status
            .success()
        {
            format_untracked_diff(&root, rel)
        } else {
            patch
        }
    } else {
        let mut combined = if has_head_commit {
            run_git_checked(&root, &["diff", "HEAD"]).await?
        } else {
            let mut c = run_git_checked(&root, &["diff", "--cached"]).await?;
            c.push_str(&run_git_checked(&root, &["diff"]).await?);
            c
        };
        if combined.len() < MAX_DIFF_BYTES {
            let st = status(&root).await;
            for file in st.files.into_iter().filter(|f| f.untracked) {
                if combined.len() >= MAX_DIFF_BYTES {
                    break;
                }
                combined.push_str(&format_untracked_diff(&root, &file.path));
            }
        }
        combined
    };

    let (diff, truncated) = truncate_utf8(raw, MAX_DIFF_BYTES);
    Ok(GitDiffResult {
        path: path.map(ToOwned::to_owned),
        diff,
        truncated,
    })
}

pub(super) async fn create_branch(workspace: &Path, name: &str) -> Result<()> {
    let root = repo_root(workspace)
        .await
        .ok_or_else(|| Error::Config("workspace is not a git repository".into()))?;
    if name.is_empty() || name.starts_with('-') || name.contains("@{") || name.contains('\0') {
        return Err(Error::Config("invalid Git branch name".into()));
    }
    run_git_checked(&root, &["check-ref-format", "--branch", name]).await?;
    run_git_checked(&root, &["branch", "--", name]).await?;
    Ok(())
}

// A file avoids Windows command length limits and preserves literal spaces and newlines.
async fn selected_git(root: &Path, args: &[&str], paths: &[&str]) -> Result<()> {
    let mut spec = tempfile::NamedTempFile::new()?;
    for path in paths {
        spec.write_all(path.as_bytes())?;
        spec.write_all(&[0])?;
    }
    let flag = format!("--pathspec-from-file={}", spec.path().display());
    let mut command = vec!["--literal-pathspecs"];
    command.extend_from_slice(args);
    command.extend([flag.as_str(), "--pathspec-file-nul"]);
    run_git_checked(root, &command).await?;
    Ok(())
}

pub(super) async fn commit(
    workspace: &Path,
    message: &str,
    push: bool,
    paths: &[String],
) -> Result<GitCommitResult> {
    let message = message.trim();
    if message.is_empty() {
        return Err(Error::Config("commit message cannot be empty".into()));
    }
    let root = repo_root(workspace)
        .await
        .ok_or_else(|| Error::Config("workspace is not a git repository".into()))?;

    if paths.is_empty() {
        return Err(Error::Config(
            "select at least one changed file to commit".into(),
        ));
    }
    let changes = status(&root).await.files;
    let by_path: BTreeMap<_, _> = changes
        .iter()
        .map(|file| (file.path.as_str(), file))
        .collect();
    let mut selected = Vec::new();
    let mut new_files = Vec::new();
    for path in paths {
        let file = by_path.get(path.as_str()).ok_or_else(|| {
            Error::Config(format!(
                "selected Git change is no longer available: {path}"
            ))
        })?;
        if file.status == "U" {
            return Err(Error::Config(format!(
                "resolve Git conflicts before committing: {path}"
            )));
        }
        selected.push(path.as_str());
        selected.extend(file.renamed_from.as_deref());
        if file.untracked {
            new_files.push(path.as_str());
        }
    }

    // --only leaves every unchecked index entry alone. New files must first be visible to Git.
    if !new_files.is_empty() {
        selected_git(&root, &["add", "--intent-to-add"], &new_files).await?;
    }
    if let Err(error) = selected_git(&root, &["commit", "--only", "-m", message], &selected).await {
        if !new_files.is_empty() {
            selected_git(&root, &["reset", "--quiet"], &new_files).await?;
        }
        return Err(error);
    }
    let hash = run_git_checked(&root, &["rev-parse", "--short", "HEAD"])
        .await?
        .trim()
        .to_owned();
    let summary = message.lines().next().unwrap_or(message).to_owned();

    // The commit is durable. A failed push must not invite a retry of the commit itself.
    let pushed = push && push_branch(&root).await.is_ok();

    Ok(GitCommitResult {
        hash,
        summary,
        pushed,
    })
}

async fn push_branch(root: &Path) -> Result<()> {
    let has_upstream = run_git(
        root,
        &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"],
    )
    .await
    .is_ok_and(|o| o.status.success());
    if has_upstream {
        run_git_checked(root, &["push"]).await?;
    } else {
        let branch = run_git_checked(root, &["rev-parse", "--abbrev-ref", "HEAD"])
            .await?
            .trim()
            .to_owned();
        run_git_checked(root, &["push", "-u", "origin", &branch]).await?;
    }
    Ok(())
}

#[cfg(test)]
pub(super) mod tests {
    use super::*;

    pub(crate) async fn init_temp_repo() -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        run_git_checked(dir.path(), &["init", "-b", "main"])
            .await
            .unwrap();
        run_git_checked(dir.path(), &["config", "user.email", "test@example.com"])
            .await
            .unwrap();
        run_git_checked(dir.path(), &["config", "user.name", "Test User"])
            .await
            .unwrap();
        std::fs::write(dir.path().join("README.md"), "hello\n").unwrap();
        run_git_checked(dir.path(), &["add", "-A"]).await.unwrap();
        run_git_checked(dir.path(), &["commit", "-m", "initial"])
            .await
            .unwrap();
        dir
    }

    #[tokio::test]
    async fn creating_a_branch_preserves_head_and_uncommitted_files() {
        let repo = init_temp_repo().await;
        let root = repo.path();
        std::fs::write(root.join("README.md"), "draft").unwrap();
        create_branch(root, "topic/a").await.unwrap();
        assert_eq!(
            run_git_checked(root, &["branch", "--show-current"])
                .await
                .unwrap()
                .trim(),
            "main"
        );
        assert_eq!(
            std::fs::read_to_string(root.join("README.md")).unwrap(),
            "draft"
        );
        for name in ["topic/a", "-f", "bad..name", "@{-1}", ""] {
            assert!(create_branch(root, name).await.is_err());
        }
    }

    #[tokio::test]
    async fn status_reports_not_repo_outside_git_directory() {
        let dir = tempfile::tempdir().unwrap();
        let st = status(dir.path()).await;
        assert!(!st.is_repo);
        assert!(st.files.is_empty());
    }

    #[tokio::test]
    async fn status_and_diff_cover_modified_and_untracked_files() {
        let repo = init_temp_repo().await;
        std::fs::write(repo.path().join("README.md"), "hello\nworld\n").unwrap();
        std::fs::write(repo.path().join("new.txt"), "line1\nline2\n").unwrap();

        let st = status(repo.path()).await;
        assert!(st.is_repo);
        assert_eq!(st.branch.as_deref(), Some("main"));
        assert!(!st.is_worktree);
        assert_eq!(st.files.len(), 2);

        let readme = st.files.iter().find(|f| f.path == "README.md").unwrap();
        assert_eq!(readme.status, "M");
        assert_eq!(readme.additions, 1);
        assert!(!readme.untracked);

        let new_file = st.files.iter().find(|f| f.path == "new.txt").unwrap();
        assert_eq!(new_file.status, "?");
        assert_eq!(new_file.additions, 2);
        assert!(new_file.untracked);

        let full = diff(repo.path(), None).await.unwrap();
        assert!(full.diff.contains("+world"));
        assert!(full.diff.contains("+line1"));
        assert!(!full.truncated);

        let single = diff(repo.path(), Some("new.txt")).await.unwrap();
        assert!(single.diff.contains("+line2"));
        assert!(!single.diff.contains("+world"));
    }

    #[tokio::test]
    async fn diff_rejects_parent_directory_traversal() {
        let repo = init_temp_repo().await;
        let err = diff(repo.path(), Some("../secret.txt")).await.unwrap_err();
        assert!(err.to_string().contains("escapes workspace root"));
    }

    #[tokio::test]
    async fn commit_rejects_an_empty_message_or_unchanged_selection() {
        let repo = init_temp_repo().await;
        assert!(commit(repo.path(), "   ", false, &["README.md".into()])
            .await
            .is_err());
        assert!(
            commit(repo.path(), "no changes", false, &["README.md".into()])
                .await
                .is_err()
        );

        std::fs::write(repo.path().join("feature.rs"), "fn main() {}\n").unwrap();
        let res = commit(
            repo.path(),
            "feat: add feature",
            false,
            &["feature.rs".into()],
        )
        .await
        .unwrap();
        assert!(!res.hash.is_empty());
        assert_eq!(res.summary, "feat: add feature");
        assert!(!res.pushed);

        let st = status(repo.path()).await;
        assert!(st.files.is_empty());
    }

    #[tokio::test]
    async fn checking_a_rename_includes_both_paths_and_handles_staged_deletions() {
        let repo = init_temp_repo().await;
        let root = repo.path();
        run_git_checked(root, &["mv", "README.md", "新文件.md"])
            .await
            .unwrap();
        let paths = ["新文件.md".to_string()];
        commit(root, "rename", false, &paths).await.unwrap();
        assert!(status(root).await.files.is_empty());
        assert!(!run_git(root, &["show", "HEAD:README.md"])
            .await
            .unwrap()
            .status
            .success());
        run_git_checked(root, &["rm", "新文件.md"]).await.unwrap();
        assert!(diff(root, Some("新文件.md"))
            .await
            .unwrap()
            .diff
            .contains("-hello"));
        commit(root, "remove", false, &paths).await.unwrap();
        assert!(status(root).await.files.is_empty());
    }

    #[tokio::test]
    async fn failed_commit_does_not_stage_new_files_or_lose_them_on_retry() {
        let repo = init_temp_repo().await;
        let root = repo.path();
        std::fs::write(root.join("new.rs"), "test").unwrap();
        let paths = ["new.rs".to_string()];
        run_git_checked(root, &["config", "user.name", ""])
            .await
            .unwrap();
        assert!(commit(root, "changes", false, &paths).await.is_err());
        assert!(status(root).await.files[0].untracked);
        run_git_checked(root, &["config", "user.name", "Test User"])
            .await
            .unwrap();
        commit(root, "changes", false, &paths).await.unwrap();
        assert_eq!(
            run_git_checked(root, &["show", "HEAD:new.rs"])
                .await
                .unwrap(),
            "test"
        );
    }
}
