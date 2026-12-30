//! Exercises project boundaries and the coordinates consumed by the editor.
use queryone_ide::{Project, Search};
use std::fs;

fn search(query: &str) -> Search {
    Search {
        query: query.into(),
        ..Default::default()
    }
}

#[test]
fn search_uses_unsaved_text_and_counts_utf16_columns_without_crlf() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("a.ts"), "old name").unwrap();
    fs::write(root.path().join("b.ts"), "header\r\n🐳 中国name name\r\n").unwrap();
    let project = Project::open(root.path()).unwrap();
    let mut query = search("name");
    query.buffers.insert("a.ts".into(), "edit NAME".into());
    let result = project.search(query).unwrap();
    assert!(!result.truncated);
    assert_eq!(result.hits.len(), 3);
    let locations: Vec<_> = result
        .hits
        .iter()
        .map(|h| (h.path.as_str(), h.line, h.column, h.end))
        .collect();
    assert_eq!(
        locations,
        [("a.ts", 0, 5, 9), ("b.ts", 1, 5, 9), ("b.ts", 1, 10, 14)]
    );
    assert_eq!(result.hits[1].text, "🐳 中国name name");
}

#[test]
fn replacements_are_previewed_without_writing_and_skip_generated_or_ignored_files() {
    let root = tempfile::tempdir().unwrap();
    for dir in ["node_modules", "target", "src", ".git"] {
        fs::create_dir(root.path().join(dir)).unwrap();
        fs::write(
            root.path().join(dir).join("a.py"),
            "get_Name get_Name2 get_name",
        )
        .unwrap();
    }
    fs::write(root.path().join(".gitignore"), "secret.py\n").unwrap();
    fs::write(root.path().join("secret.py"), "get_Name").unwrap();
    fs::write(root.path().join("data"), b"get_Name\0").unwrap();
    let project = Project::open(root.path()).unwrap();
    let result = project
        .search(Search {
            regex: true,
            whole_word: true,
            case_sensitive: true,
            replacement: Some("set_$1".into()),
            ..search(r"get_(Name)")
        })
        .unwrap();
    assert_eq!(result.hits.len(), 1);
    assert_eq!(result.hits[0].path, "src/a.py");
    assert_eq!(result.hits[0].replacement.as_deref(), Some("set_Name"));
    assert_eq!(
        project.read("src/a.py").unwrap(),
        "get_Name get_Name2 get_name"
    );
    assert!(project
        .search(Search {
            regex: true,
            ..search("[")
        })
        .is_err());
}

#[test]
fn files_and_overlays_cannot_escape_the_open_project() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("src");
    fs::create_dir(&root).unwrap();
    fs::write(dir.path().join("private"), "password").unwrap();
    let project = Project::open(&root).unwrap();
    for name in [
        "../private",
        "..\\private",
        "C:/private",
        "/private",
        "x:stream",
    ] {
        assert!(project.read(name).is_err());
        let mut query = search("value");
        query.buffers.insert(name.into(), "value".into());
        assert!(project.search(query).is_err(), "{name}");
    }
}

#[test]
fn search_bounds_results_and_reports_omitted_matches() {
    let root = tempfile::tempdir().unwrap();
    fs::write(root.path().join("huge.py"), "a\n".repeat(5000)).unwrap();
    let output = Project::open(root.path())
        .unwrap()
        .search(search("a"))
        .unwrap();
    assert!(output.truncated);
    assert!(!output.hits.is_empty() && output.hits.len() < 5000);
}
