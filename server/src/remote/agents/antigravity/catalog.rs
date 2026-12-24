//! Discovers Antigravity CLI skill names without opening project instructions.
use std::path::Path;

use super::SharedSession;

fn skill_names(root: &Path) -> Vec<String> {
    std::fs::read_dir(root)
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| entry.path().join("SKILL.md").is_file())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .collect()
}

pub(super) fn discover(shared: &SharedSession) {
    let Some(home) = dirs::home_dir() else { return };
    let cwd = shared.lock().workspace.clone();
    let weak = std::sync::Arc::downgrade(shared);
    tokio::task::spawn_blocking(move || {
        let mut skills = skill_names(&home.join(".gemini/antigravity-cli/builtin/skills"));
        let mut files = Vec::new();
        let root = Path::new(&cwd);
        if root.is_absolute() {
            skills.extend(skill_names(&root.join(".agents/skills")));
            for name in ["AGENTS.md", "GEMINI.md"] {
                if let Ok(meta) = root.join(name).symlink_metadata() {
                    if meta.is_file() {
                        files.push((name.to_owned(), meta.len().div_ceil(4)));
                    }
                }
            }
        }
        skills.sort();
        skills.dedup();
        // A configured server count cannot tell us how many tools negotiated successfully.
        let empty = home
            .join(".gemini/config/mcp_config.json")
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() == 0);
        if let Some(shared) = weak.upgrade() {
            let mut guard = shared.lock();
            let context = &mut guard.transcript.context;
            context.skills = Some(skills);
            context.mcp = empty.then(Vec::new);
            context.catalog.get_or_insert_default().files = files;
            guard.bump();
        }
    });
}

#[cfg(test)]
#[test]
fn lists_only_skill_directories_with_a_manifest() {
    let temp = tempfile::tempdir().unwrap();
    let root = temp.path();
    std::fs::create_dir_all(root.join("review")).unwrap();
    std::fs::create_dir_all(root.join("incomplete")).unwrap();
    std::fs::write(root.join("review/SKILL.md"), "skill").unwrap();
    assert_eq!(skill_names(root), vec!["review"]);
}
