//! Discovers native OpenCode models in the draft workspace without creating an empty session.

use crate::{remote::models::Model, Error, Result};
use std::{
    collections::HashSet,
    path::{Path, PathBuf},
    time::{Duration, Instant, SystemTime},
};
use tokio::sync::Mutex;

#[derive(Default)]
pub(super) struct Catalog(Mutex<Option<Snapshot>>);

struct Snapshot {
    workspace: PathBuf,
    executable: PathBuf,
    at: Instant,
    configs: ConfigVersions,
    models: Vec<Model>,
}

// OpenCode identifies a model by provider/model, where the model may itself contain slashes.
pub(super) fn native_choice(id: &str, label: Option<&str>) -> Option<Model> {
    let (provider, name) = id.split_once('/')?;
    if provider.is_empty()
        || name.is_empty()
        || id.chars().any(|c| c.is_whitespace() || c.is_control())
    {
        return None;
    }
    let mut model = Model::named(id.into(), label.unwrap_or(name).into(), name.into());
    model.provider = Some(provider.into());
    Some(model)
}

// Keep credentials out of the cache. Capture metadata before spawning so an edit
// during discovery causes another lookup on the next request.
pub(super) type ConfigVersions = Vec<Option<(SystemTime, u64)>>;

pub(super) fn config_versions(root: &Path) -> ConfigVersions {
    let global = std::env::var_os("XDG_CONFIG_HOME")
        .filter(|dir| !dir.is_empty())
        .map(PathBuf::from)
        .or_else(|| dirs::home_dir().map(|dir| dir.join(".config")))
        .map(|dir| dir.join("opencode"));
    [root.to_owned(), root.join(".opencode")]
        .into_iter()
        .chain(global)
        .flat_map(|dir| ["opencode.json", "opencode.jsonc"].map(|file| dir.join(file)))
        .chain(std::env::var_os("OPENCODE_CONFIG").map(|file| root.join(file)))
        .map(|path| {
            let meta = std::fs::metadata(path).ok()?;
            Some((meta.modified().ok()?, meta.len()))
        })
        .collect()
}

impl Catalog {
    pub(super) async fn list(&self, executable: &Path, workspace: &str) -> Result<Vec<Model>> {
        let root = Path::new(workspace);
        if !root.is_absolute() || !root.is_dir() {
            return Err(Error::Config(
                "OpenCode draft requires an existing workspace".into(),
            ));
        }
        // Menu display and pick both validate the catalog. Coalesce them without sharing project providers.
        let mut cache = self.0.lock().await;
        let configs = config_versions(root);
        if let Some(s) = &*cache {
            if s.workspace == root
                && s.executable == executable
                && s.configs == configs
                && s.at.elapsed() < Duration::from_secs(15)
            {
                return Ok(s.models.clone());
            }
        }
        let mut cmd = super::process::build_command(executable, &["models"], None);
        cmd.current_dir(root)
            .env("NO_COLOR", "1")
            .env("OPENCODE_DISABLE_AUTOUPDATE", "1");
        let output = tokio::time::timeout(Duration::from_secs(10), cmd.output())
            .await
            .map_err(|_| Error::Provider("OpenCode models timed out after 10 seconds".into()))??;
        if !output.status.success() {
            return Err(Error::Provider(format!(
                "OpenCode models failed with {}",
                output.status
            )));
        }
        let mut seen = HashSet::new();
        let models: Vec<_> = String::from_utf8_lossy(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|id| seen.insert(*id))
            .filter_map(|id| native_choice(id, None))
            .collect();
        *cache = Some(Snapshot {
            workspace: root.into(),
            executable: executable.into(),
            at: Instant::now(),
            configs,
            models: models.clone(),
        });
        Ok(models)
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[tokio::test]
    async fn editing_or_removing_project_models_updates_the_next_menu_without_a_wait() {
        let root = tempfile::tempdir().unwrap();
        let executable = root.path().join("opencode");
        std::fs::write(
            &executable,
            "#!/bin/sh\nif test -f opencode.json; then cat opencode.json; else echo vendor/default; fi\n",
        )
        .unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let catalog = Catalog::default();
        let workspace = root.path().to_str().unwrap();
        let config = root.path().join("opencode.json");
        for expected in [
            "vendor/default",
            "custom/a",
            "custom/second",
            "vendor/default",
        ] {
            if expected != "vendor/default" {
                std::fs::write(&config, expected).unwrap();
            } else if config.exists() {
                std::fs::remove_file(&config).unwrap();
            }
            let items = catalog.list(&executable, workspace).await.unwrap();
            assert_eq!(items[0].id, expected);
        }
    }

    #[tokio::test]
    async fn picking_a_model_reuses_the_workspace_catalog_and_preserves_nested_ids() {
        let root = tempfile::tempdir().unwrap();
        let executable = root.path().join("opencode");
        std::fs::write(
            &executable,
            r#"#!/bin/sh
set -e
test "$1" = models
test ! -e called
touch called
printf 'status message\na/model\na/model\nb/org/model\n'
"#,
        )
        .unwrap();
        std::fs::set_permissions(&executable, std::fs::Permissions::from_mode(0o700)).unwrap();
        let catalog = Catalog::default();
        for folder in ["one", "two"] {
            let dir = root.path().join(folder);
            std::fs::create_dir(&dir).unwrap();
            let workspace = dir.to_str().unwrap();
            let models = catalog.list(&executable, workspace).await.unwrap();
            assert_eq!(models.len(), 2);
            assert_eq!(models[1].id, "b/org/model");
            assert_eq!(models[1].provider.as_deref(), Some("b"));
            assert_eq!(models[1].label, "org/model");
            assert_eq!(catalog.list(&executable, workspace).await.unwrap(), models);
            assert!(dir.join("called").exists());
        }
        assert!(catalog
            .list(&executable, "/missing-queryone-dir")
            .await
            .is_err());
    }
}
