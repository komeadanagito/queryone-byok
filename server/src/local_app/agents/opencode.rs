//! Manages QueryOne's OpenCode provider without replacing unrelated user settings.
use super::*;

fn path(home: &Path) -> PathBuf {
    home.join(".config/opencode/opencode.json")
}

pub(super) fn managed(home: &Path) -> bool {
    path(home).with_extension("queryone-state").exists()
}

pub(super) fn status(home: &Path) -> AgentStatus {
    let file = path(home);
    let root = read_json_object(&file).unwrap_or_default();
    AgentStatus {
        id: AgentId::Opencode,
        auth_preview: Some(super::auth_json_preview(
            &super::auth_file_path_in(home, AgentId::Opencode).expect("OpenCode auth path"),
        )),
        installed: file.exists()
            || crate::local_app::cli_tools::resolve_executable("opencode").is_some(),
        config_path: Some(file.display().to_string()),
        live_model: root["model"].as_str().map(String::from),
        live_base_url: root
            .pointer("/provider/queryone/options/baseURL")
            .and_then(Value::as_str)
            .map(String::from),
        auth_file_path: super::auth_file_path_in(home, AgentId::Opencode)
            .map(|path| path.to_string_lossy().into_owned()),
    }
}

fn save(file: &Path, data: &Value) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(file.parent().unwrap())?;
    serde_json::to_writer_pretty(&mut temp, data)?;
    temp.as_file().sync_all()?;
    temp.persist(file).map_err(|e| e.error)?;
    Ok(())
}

pub(super) fn apply(home: &Path, target: Option<&LiveTarget>) -> Result<()> {
    let file = path(home);
    let backup = file.with_extension("queryone-state");
    if target.is_none() && !backup.try_exists()? {
        return Ok(());
    }
    let mut root = if file.try_exists()? {
        serde_json::from_slice::<Value>(&fs::read(&file)?)?
    } else {
        serde_json::json!({})
    };
    if !root.is_object() || root.get("provider").is_some_and(|v| !v.is_object()) {
        return Err(Error::Config(
            "OpenCode config and provider must be JSON objects".into(),
        ));
    }
    if let Some(t) = target {
        let model = t.model_id.trim();
        if model.is_empty() {
            return Err(Error::Config("OpenCode requires a model ID".into()));
        }
        fs::create_dir_all(file.parent().unwrap())?;
        if !backup.try_exists()? {
            if root.pointer("/provider/queryone").is_some() {
                return Err(Error::Config(
                    "OpenCode provider queryone already exists".into(),
                ));
            }
            save(
                &backup,
                &serde_json::json!({"model":root.get("model"),"provider":root.get("provider").is_some()}),
            )?;
        }
        let npm = if t.wire_protocol == "responses" {
            "@ai-sdk/openai"
        } else {
            "@ai-sdk/openai-compatible"
        };
        root["provider"]["queryone"] = serde_json::json!({
            "npm":npm,"name":t.provider_name,
            "options":{"baseURL":t.base_url,"apiKey":t.api_key},
            "models":{(model):{"name":model}}
        });
        root["model"] = Value::String(format!("queryone/{model}"));
        save(&file, &root)?;
    } else {
        let prior: Value = serde_json::from_slice(&fs::read(&backup)?)?;
        if let Some(providers) = root.get_mut("provider").and_then(Value::as_object_mut) {
            providers.remove("queryone");
            if providers.is_empty() && prior["provider"] == false {
                root.as_object_mut().unwrap().remove("provider");
            }
        }
        if root["model"]
            .as_str()
            .is_some_and(|m| m.starts_with("queryone/"))
        {
            if prior["model"].is_null() {
                root.as_object_mut().unwrap().remove("model");
            } else {
                root["model"] = prior["model"].clone();
            }
        }
        save(&file, &root)?;
        fs::remove_file(backup)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn switching_models_and_leaving_opencode_restores_the_original_provider() {
        let home = tempfile::tempdir().unwrap();
        let file = home.path().join(".config/opencode/opencode.json");
        fs::create_dir_all(file.parent().unwrap()).unwrap();
        let original = serde_json::json!({"model":"vendor/original","provider":{"vendor":{"name":"mine"}},"theme":"dark"});
        fs::write(&file, original.to_string()).unwrap();
        let id = AgentId::parse("opencode").unwrap();
        let mut target = LiveTarget {
            provider_name: "QueryOne".into(),
            base_url: "http://localhost:8000/v1".into(),
            api_key: "test".into(),
            model_id: "vendor/model".into(),
            wire_protocol: "chat".into(),
            ..Default::default()
        };
        apply_provider_in(home.path(), id, Some(&target)).unwrap();
        let saved = read_json_object(&file).unwrap();
        assert_eq!(saved["model"], "queryone/vendor/model");
        assert_eq!(
            saved["provider"]["queryone"]["npm"],
            "@ai-sdk/openai-compatible"
        );
        target.model_id = "second".into();
        apply_provider_in(home.path(), id, Some(&target)).unwrap();
        apply_provider_in(home.path(), id, None).unwrap();
        assert_eq!(read_json_object(&file).unwrap(), original);
        fs::write(&file, "invalid").unwrap();
        assert!(apply_provider_in(home.path(), id, Some(&target)).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "invalid");
    }
}
