//! Verifies that explorer mutations affect only the chosen project entry.
use super::{create_entry, existing_entry, rename_entry};
use std::fs;

#[test]
fn renaming_a_directory_and_its_file_keeps_contents_and_never_replaces_a_sibling() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join("src/旧.ts"), "edits").unwrap();
    fs::write(root.join("src/existing.ts"), "other").unwrap();
    fs::create_dir(root.join("empty")).unwrap();
    assert!(rename_entry(root, "src", "empty", true).is_err());
    assert!(rename_entry(root, "src/旧.ts", "existing.ts", false).is_err());
    assert!(rename_entry(root, "src/旧.ts", "../other.ts", false).is_err());
    assert!(rename_entry(root, "src", ".Git", true).is_err());
    rename_entry(root, "src", "代码", true).unwrap();
    rename_entry(root, "代码/旧.ts", "new.ts", false).unwrap();
    assert!(!root.join("src").exists());
    assert_eq!(
        fs::read_to_string(root.join("代码/new.ts")).unwrap(),
        "edits"
    );
    assert_eq!(
        fs::read_to_string(root.join("代码/existing.ts")).unwrap(),
        "other"
    );
    #[cfg(windows)]
    {
        rename_entry(root, "代码/new.ts", "NEW.ts", false).unwrap();
        assert!(fs::read_dir(root.join("代码"))
            .unwrap()
            .any(|entry| entry.unwrap().file_name() == "NEW.ts"));
    }
}

#[test]
fn rename_and_delete_reject_roots_git_metadata_stale_types_and_paths_outside_the_project() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    fs::create_dir(root.join(".git")).unwrap();
    fs::write(root.join(".git/config"), "preserved").unwrap();
    fs::create_dir(root.join("src")).unwrap();
    fs::write(root.join("file"), "body").unwrap();
    for path in [
        "",
        ".",
        "..",
        "src/..",
        ".git",
        ".git/config",
        "/src",
        "src/../file",
        r"src\file",
        "C:/file",
        "missing",
        "file:stream",
    ] {
        for dir in [false, true] {
            assert!(existing_entry(root, path, dir).is_err(), "{path}");
        }
    }
    assert!(existing_entry(root, "file", true).is_err());
    assert!(existing_entry(root, "src", false).is_err());
    assert_eq!(
        existing_entry(root, "file", false).unwrap(),
        root.canonicalize().unwrap().join("file")
    );
    assert_eq!(
        existing_entry(root, "src", true).unwrap(),
        root.canonicalize().unwrap().join("src")
    );
    #[cfg(windows)]
    for name in ["file.", ".git ", "NUL", "aux.txt", "COM1.rs", "bad?name"] {
        assert!(rename_entry(root, "file", name, false).is_err(), "{name}");
    }
    #[cfg(unix)]
    {
        let outside = tempfile::tempdir().unwrap();
        fs::write(outside.path().join("file"), "body").unwrap();
        std::os::unix::fs::symlink(outside.path(), root.join("link")).unwrap();
        assert!(existing_entry(root, "link", true).is_err());
        assert!(existing_entry(root, "link/file", false).is_err());
    }
}

#[test]
fn a_template_is_visible_in_full_or_not_created_and_never_overwrites_another_file() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let contents = "from unittest import TestCase\n\n# 测试\n";
    create_entry(root, "", "test_a.py", Some(contents)).unwrap();
    let path = root.join("test_a.py");
    assert_eq!(std::fs::read_to_string(&path).unwrap(), contents);
    let error = create_entry(root, "", "test_a.py", Some("overwrite")).unwrap_err();
    assert_eq!(error.kind(), std::io::ErrorKind::AlreadyExists);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), contents);
    assert!(create_entry(root, "", "../escape.py", Some(contents)).is_err());
    assert_eq!(root.read_dir().unwrap().count(), 1);
}

#[test]
fn new_project_entries_never_replace_files_or_leave_the_chosen_folder() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    create_entry(root, "", "src", None).unwrap();
    create_entry(root, "src", "示例.py", Some("")).unwrap();
    let file = root.join("src/示例.py");
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "");
    std::fs::write(&file, "existing").unwrap();
    assert!(create_entry(root, "src", "示例.py", Some("")).is_err());
    assert_eq!(std::fs::read_to_string(&file).unwrap(), "existing");
    for (folder, name) in [
        ("src", "../outside"),
        ("..", "outside"),
        ("src", ""),
        ("src", "sub/child"),
        ("src", ".git"),
        ("src", "bad:name"),
        ("missing", "file"),
    ] {
        assert!(
            create_entry(root, folder, name, Some("")).is_err(),
            "{folder}/{name}"
        );
    }
    #[cfg(unix)]
    {
        let other = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(other.path(), root.join("linked")).unwrap();
        assert!(create_entry(root, "linked", "outside", Some("")).is_err());
    }
}

#[cfg(windows)]
#[test]
#[ignore = "requires a Windows Recycle Bin on the temporary drive"]
fn the_windows_recycle_bin_recovers_the_selected_file_and_nonempty_folder() {
    let project = tempfile::tempdir().unwrap();
    let root = project.path();
    create_entry(root, "", "临时目录", None).unwrap();
    create_entry(root, "临时目录", "test.txt", Some("")).unwrap();
    let file = root.join("临时目录/test.txt");
    fs::write(&file, "recover me").unwrap();
    for (path, directory) in [("临时目录/test.txt", false), ("临时目录", true)] {
        let target = existing_entry(root, path, directory).unwrap();
        // Use the item's own receipt so the test never searches or restores unrelated entries.
        let receipt = trash2::delete_with_info(&target).unwrap().unwrap();
        let removed = !target.exists();
        trash2::os_limited::restore_all([receipt]).unwrap();
        assert!(removed);
        assert_eq!(fs::read_to_string(&file).unwrap(), "recover me");
    }
}
