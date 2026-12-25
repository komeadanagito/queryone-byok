//! Lists, creates, removes, and prunes isolated Git worktrees for remote agent sessions.
use std::path::{Component, Path, PathBuf};

use serde::Serialize;
use uuid::Uuid;

use crate::{Error, Result};

use super::git::{is_linked_worktree, repo_root, run_git, run_git_checked};

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorktreeInfo {
    pub path: String,
    pub branch: String,
    pub repo_root: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorktreeEntry {
    pub path: String,
    pub head: String,
    pub branch: Option<String>,
    pub main: bool,
    pub bare: bool,
    pub detached: bool,
    pub prunable: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct WorktreeListing {
    pub repo_root: String,
    pub worktrees: Vec<WorktreeEntry>,
}

/// Resolves the primary repository root even when `workspace` is already a linked worktree.
async fn primary_repo_root(workspace: &Path) -> Result<PathBuf> {
    let top = repo_root(workspace)
        .await
        .ok_or_else(|| Error::Config("workspace is not a git repository".into()))?;
    if !is_linked_worktree(&top).await {
        return Ok(top);
    }
    let common = run_git_checked(&top, &["rev-parse", "--git-common-dir"]).await?;
    let common_path = PathBuf::from(common.trim());
    let full = if common_path.is_absolute() {
        common_path
    } else {
        top.join(common_path)
    };
    let canonical = std::fs::canonicalize(&full).unwrap_or(full);
    canonical
        .parent()
        .map(Path::to_path_buf)
        .ok_or_else(|| Error::Config("cannot resolve primary repository root".into()))
}

fn same_path(left: &Path, right: &Path) -> bool {
    if left == right {
        return true;
    }
    // Canonicalize when both paths exist so macOS /var -> /private/var symlinks match.
    match (std::fs::canonicalize(left), std::fs::canonicalize(right)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

fn parse_porcelain_list(output: &str, primary_root: &Path) -> Vec<WorktreeEntry> {
    let mut entries = Vec::new();
    let mut current: Option<WorktreeEntry> = None;

    let flush = |entries: &mut Vec<WorktreeEntry>, current: &mut Option<WorktreeEntry>| {
        if let Some(mut entry) = current.take() {
            if !entry.path.is_empty() {
                entry.main = same_path(Path::new(&entry.path), primary_root);
                entries.push(entry);
            }
        }
    };

    for line in output.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            flush(&mut entries, &mut current);
            continue;
        }
        if let Some(path) = trimmed.strip_prefix("worktree ") {
            flush(&mut entries, &mut current);
            current = Some(WorktreeEntry {
                path: path.to_owned(),
                head: String::new(),
                branch: None,
                main: false,
                bare: false,
                detached: false,
                prunable: false,
            });
            continue;
        }
        let Some(entry) = current.as_mut() else {
            continue;
        };
        if let Some(head) = trimmed.strip_prefix("HEAD ") {
            entry.head = head.to_owned();
        } else if let Some(branch) = trimmed.strip_prefix("branch ") {
            let short = branch.strip_prefix("refs/heads/").unwrap_or(branch);
            entry.branch = Some(short.to_owned());
        } else if trimmed == "bare" {
            entry.bare = true;
        } else if trimmed == "detached" {
            entry.detached = true;
        } else if trimmed == "prunable" || trimmed.starts_with("prunable ") {
            entry.prunable = true;
        }
    }
    flush(&mut entries, &mut current);

    // Git always emits the primary worktree first; keep that invariant even if paths differ.
    if !entries.iter().any(|entry| entry.main) {
        if let Some(first) = entries.first_mut() {
            first.main = true;
        }
    }
    entries
}

pub(super) async fn list(workspace: &Path) -> Result<WorktreeListing> {
    let primary = primary_repo_root(workspace).await?;
    let porcelain = run_git_checked(&primary, &["worktree", "list", "--porcelain"]).await?;
    let worktrees = parse_porcelain_list(&porcelain, &primary);
    Ok(WorktreeListing {
        repo_root: primary.to_string_lossy().into_owned(),
        worktrees,
    })
}

pub(super) fn sanitize_branch_name(raw: Option<&str>) -> String {
    let fallback = || format!("byok/{}", &Uuid::new_v4().simple().to_string()[..8]);
    let Some(input) = raw.map(str::trim).filter(|s| !s.is_empty()) else {
        return fallback();
    };
    let mut cleaned = String::with_capacity(input.len());
    let mut prev_dash = false;
    for ch in input.chars() {
        let valid = ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '/');
        if valid {
            cleaned.push(ch);
            prev_dash = false;
        } else if !prev_dash {
            cleaned.push('-');
            prev_dash = true;
        }
    }
    let trimmed = cleaned.trim_matches(|c| matches!(c, '-' | '/' | '.'));
    if trimmed.is_empty() || trimmed.contains("..") {
        fallback()
    } else {
        trimmed.to_owned()
    }
}

fn worktrees_base(primary_root: &Path) -> Result<PathBuf> {
    let parent = primary_root
        .parent()
        .ok_or_else(|| Error::Config("repository root has no parent directory".into()))?;
    Ok(parent.join(".byok-worktrees"))
}

fn worktree_dir_for(primary_root: &Path, branch: &str) -> Result<PathBuf> {
    let base = worktrees_base(primary_root)?;
    let repo_name = primary_root
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo");
    let slug = branch.replace('/', "-");
    let candidate = base.join(format!("{repo_name}-{slug}"));
    if !candidate.exists() {
        return Ok(candidate);
    }
    let suffix = &Uuid::new_v4().simple().to_string()[..6];
    Ok(base.join(format!("{repo_name}-{slug}-{suffix}")))
}

fn resolve_target_path(primary_root: &Path, requested: &Path) -> Result<PathBuf> {
    if requested.as_os_str().is_empty() {
        return Err(Error::Config("worktree path cannot be empty".into()));
    }
    if requested
        .components()
        .any(|component| matches!(component, Component::ParentDir))
    {
        return Err(Error::Config(format!(
            "worktree path cannot contain parent traversal: {}",
            requested.display()
        )));
    }
    let target = if requested.is_absolute() {
        requested.to_path_buf()
    } else {
        worktrees_base(primary_root)?.join(requested)
    };
    if target.exists() {
        return Err(Error::Config(format!(
            "worktree path already exists: {}",
            target.display()
        )));
    }
    Ok(target)
}

pub(super) async fn create(workspace: &Path, branch: Option<&str>) -> Result<WorktreeInfo> {
    create_at(workspace, branch, None).await
}

pub(super) async fn create_at(
    workspace: &Path,
    branch: Option<&str>,
    target_path: Option<&Path>,
) -> Result<WorktreeInfo> {
    let primary = primary_repo_root(workspace).await?;
    let branch_name = sanitize_branch_name(branch);
    let target = match target_path {
        Some(path) => resolve_target_path(&primary, path)?,
        None => worktree_dir_for(&primary, &branch_name)?,
    };
    if let Some(parent) = target.parent() {
        std::fs::create_dir_all(parent).map_err(|error| {
            Error::Config(format!(
                "create worktrees directory {}: {error}",
                parent.display()
            ))
        })?;
    }
    let target_str = target.to_string_lossy().into_owned();
    run_git_checked(
        &primary,
        &["worktree", "add", "-b", &branch_name, &target_str],
    )
    .await?;

    Ok(WorktreeInfo {
        path: target_str,
        branch: branch_name,
        repo_root: primary.to_string_lossy().into_owned(),
    })
}

pub(super) async fn prune(workspace: &Path) -> Result<()> {
    let primary = primary_repo_root(workspace).await?;
    run_git_checked(&primary, &["worktree", "prune"]).await?;
    Ok(())
}

pub(super) async fn remove(worktree_path: &Path, force: bool) -> Result<()> {
    if !is_linked_worktree(worktree_path).await {
        return Err(Error::Config(
            "refusing to remove primary repository checkout; not a linked worktree".into(),
        ));
    }
    let primary = primary_repo_root(worktree_path).await?;
    let target_str = worktree_path.to_string_lossy().into_owned();
    let args: Vec<&str> = if force {
        vec!["worktree", "remove", "--force", &target_str]
    } else {
        vec!["worktree", "remove", &target_str]
    };
    run_git_checked(&primary, &args).await?;
    // Clean any dangling administrative files left behind by moved or deleted worktrees.
    let _ = run_git(&primary, &["worktree", "prune"]).await;
    Ok(())
}

/// Removes or prunes a linked worktree belonging to `workspace`'s repository.
/// Rejecting unknown paths ensures remote callers cannot target directories outside this repo.
pub(super) async fn remove_for_repo(
    workspace: &Path,
    target_path: Option<&Path>,
    force: bool,
) -> Result<String> {
    let Some(target) = target_path else {
        remove(workspace, force).await?;
        return Ok(workspace.to_string_lossy().into_owned());
    };
    let listing = list(workspace).await?;
    let entry = listing
        .worktrees
        .iter()
        .find(|item| same_path(Path::new(&item.path), target))
        .ok_or_else(|| {
            Error::Config(format!(
                "worktree not found in repository: {}",
                target.display()
            ))
        })?;
    if entry.main {
        return Err(Error::Config(
            "refusing to remove primary repository checkout; not a linked worktree".into(),
        ));
    }
    let entry_path = Path::new(&entry.path);
    if entry.prunable || !entry_path.exists() {
        prune(Path::new(&listing.repo_root)).await?;
        return Ok(entry.path.clone());
    }
    remove(entry_path, force).await?;
    Ok(entry.path.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::remote::git::{status, tests::init_temp_repo};

    #[test]
    fn sanitize_branch_name_cleans_unsafe_characters() {
        assert_eq!(
            sanitize_branch_name(Some("feat/my feature")),
            "feat/my-feature"
        );
        assert_eq!(sanitize_branch_name(Some("  fix..bug  ")), "fix-bug");
        let generated = sanitize_branch_name(Some("   "));
        assert!(generated.starts_with("byok/"));
    }

    #[test]
    fn porcelain_parser_extracts_primary_linked_detached_and_prunable_entries() {
        let raw = "\
worktree /repo
HEAD 1111111
branch refs/heads/main

worktree /repo-wt
HEAD 2222222
branch refs/heads/feat/workbench

worktree /repo-stale
HEAD 3333333
detached
prunable gitdir file points to non-existent location
";
        let entries = parse_porcelain_list(raw, Path::new("/repo"));
        assert_eq!(entries.len(), 3);
        assert!(entries[0].main);
        assert_eq!(entries[0].branch.as_deref(), Some("main"));
        assert!(!entries[1].main);
        assert_eq!(entries[1].branch.as_deref(), Some("feat/workbench"));
        assert!(!entries[2].main);
        assert!(entries[2].detached);
        assert!(entries[2].prunable);
        assert!(entries[2].branch.is_none());
    }

    #[tokio::test]
    async fn create_and_remove_isolated_worktree_without_touching_primary() {
        let repo = init_temp_repo().await;
        let info = create(repo.path(), Some("feat/remote-wt")).await.unwrap();
        let wt_path = PathBuf::from(&info.path);
        assert!(wt_path.exists());
        assert_eq!(info.branch, "feat/remote-wt");

        let listing = list(repo.path()).await.unwrap();
        assert_eq!(listing.worktrees.len(), 2);
        assert!(listing.worktrees.iter().any(|w| w.main));
        assert!(listing
            .worktrees
            .iter()
            .any(|w| !w.main && w.branch.as_deref() == Some("feat/remote-wt")));

        let wt_status = status(&wt_path).await;
        assert!(wt_status.is_repo);
        assert!(wt_status.is_worktree);
        assert_eq!(wt_status.branch.as_deref(), Some("feat/remote-wt"));

        // Edits in worktree do not appear in primary repo.
        std::fs::write(wt_path.join("isolated.txt"), "only in worktree\n").unwrap();
        assert!(status(repo.path()).await.files.is_empty());

        // Refuses to remove the primary repository checkout.
        assert!(remove(repo.path(), true).await.is_err());

        // Refuses non-forced remove on dirty worktree, succeeds with force.
        assert!(remove(&wt_path, false).await.is_err());
        remove(&wt_path, true).await.unwrap();
        assert!(!wt_path.exists());

        let after = list(repo.path()).await.unwrap();
        assert_eq!(after.worktrees.len(), 1);
    }

    #[tokio::test]
    async fn create_at_rejects_traversal_and_remove_for_repo_prunes_deleted_worktrees() {
        let repo = init_temp_repo().await;
        assert!(
            create_at(repo.path(), Some("feat/bad"), Some(Path::new("../escape")))
                .await
                .is_err()
        );

        let custom = create_at(
            repo.path(),
            Some("feat/custom"),
            Some(Path::new("custom-slot")),
        )
        .await
        .unwrap();
        let custom_path = PathBuf::from(&custom.path);
        assert!(custom_path.exists());
        assert!(create_at(
            repo.path(),
            Some("feat/dup"),
            Some(Path::new("custom-slot")),
        )
        .await
        .is_err());

        // Unknown paths outside the repository are refused.
        let outsider = tempfile::tempdir().unwrap();
        assert!(remove_for_repo(repo.path(), Some(outsider.path()), true)
            .await
            .is_err());

        // Primary checkout is refused even through remove_for_repo.
        assert!(remove_for_repo(repo.path(), Some(repo.path()), true)
            .await
            .is_err());

        // Manually removing the directory leaves a prunable entry; remove_for_repo prunes it.
        std::fs::remove_dir_all(&custom_path).unwrap();
        let stale = list(repo.path()).await.unwrap();
        assert!(stale.worktrees.iter().any(|w| w.prunable));

        remove_for_repo(repo.path(), Some(&custom_path), false)
            .await
            .unwrap();
        let cleaned = list(repo.path()).await.unwrap();
        assert_eq!(cleaned.worktrees.len(), 1);
        assert!(cleaned.worktrees[0].main);
    }
}
