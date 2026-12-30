//! Resolves the initial desktop page and explicit OS file-open requests.
use cursor_server::store::StartupPage;
use std::path::Path;

pub(super) fn startup_route(page: StartupPage) -> &'static str {
    match page {
        StartupPage::Agent => "#/remote/agent",
        StartupPage::Ide => "#/remote/agent?ide=1",
        StartupPage::ModelConfig => "#/harness/cursor",
    }
}

pub(super) fn project_route(path: &Path) -> Option<String> {
    let path = std::path::absolute(path).ok()?;
    let metadata = path.metadata().ok()?;
    let mut query = url::form_urlencoded::Serializer::new(String::new());
    query.append_pair("ide", "1");
    if metadata.is_dir() {
        query.append_pair("project", path.to_str()?);
    } else if metadata.is_file() {
        query.append_pair("project", path.parent()?.to_str()?);
        query.append_pair("file", path.file_name()?.to_str()?);
    } else {
        return None;
    }
    Some(format!("#/remote/agent?{}", query.finish()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_and_file_drops_preserve_unicode_and_url_delimiters() {
        let temp = tempfile::tempdir().unwrap();
        let folder = temp.path().join("项目 & one");
        let file = folder.join("#a +%.rs");
        assert!(project_route(&folder).is_none());
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(&file, "").unwrap();
        for path in [&folder, &file] {
            let route = project_route(path).unwrap();
            let query = route.strip_prefix("#/remote/agent?").unwrap();
            let pairs = url::form_urlencoded::parse(query.as_bytes())
                .collect::<std::collections::HashMap<_, _>>();
            assert_eq!(pairs["project"], folder.to_str().unwrap());
            assert_eq!(pairs["ide"], "1");
            assert_eq!(
                pairs.get("file").map(|v| v.as_ref()),
                (path == &file).then_some("#a +%.rs")
            );
        }
    }
}
