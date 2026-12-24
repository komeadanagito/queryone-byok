//! Detects and writes Claude Desktop 3P profiles and model route mappings following cc-switch.
use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use serde::Serialize;
use serde_json::{json, Map, Value};

use crate::{Error, Result};

use super::agents::{AgentMode, AgentProvider};

pub const PROFILE_ID: &str = "00000000-0000-4000-8000-000000157211";
pub const PROFILE_NAME: &str = "QueryOne";
pub const CLAUDE_DESKTOP_PROXY_PREFIX: &str = "/claude-desktop";
const DEFAULT_CREATED_AT: &str = "2024-01-01T00:00:00Z";
const CONFIG_FILE: &str = "claude_desktop_config.json";
const CONFIG_LIBRARY_DIR: &str = "configLibrary";

const CLAUDE_ROUTE_PREFIX: &str = "claude-";
const ANTHROPIC_CLAUDE_ROUTE_PREFIX: &str = "anthropic/claude-";

const SONNET_ROUTE_ID: &str = "claude-sonnet-5";
const OPUS_ROUTE_ID: &str = "claude-opus-5";
const LEGACY_OPUS_ROUTE_ID: &str = "claude-opus-4-8";
const FABLE_ROUTE_ID: &str = "claude-fable-5";
const CURRENT_HAIKU_ROUTE_ID: &str = "claude-haiku-5-5";
const LEGACY_HAIKU_ROUTE_ID: &str = "claude-haiku-4-5";

/// Keys owned by our 3P profile; cleared on reset and replaced on apply without touching user keys.
const PROFILE_FLOOR_KEYS: &[&str] = &[
    "inferenceProvider",
    "inferenceGatewayBaseUrl",
    "inferenceGatewayApiKey",
    "inferenceGatewayAuthScheme",
    "inferenceModels",
    "modelDiscoveryEnabled",
];

#[cfg(windows)]
const WINDOWS_MSIX_PACKAGE: &str = "Claude_pzs8sxrjxfjjc";

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
pub struct ClaudeDesktopStatus {
    pub supported: bool,
    pub installed: bool,
    pub configured: bool,
    pub applied_id: Option<String>,
    pub profile_path: Option<String>,
    pub actual_base_url: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DesktopModelRoute {
    pub route_id: String,
    pub upstream_model: String,
    pub label_override: Option<String>,
    pub supports_1m: bool,
}

#[derive(Clone, Debug)]
pub struct ClaudeDesktopPaths {
    pub normal_config_path: PathBuf,
    pub threep_config_path: PathBuf,
    pub config_library_path: PathBuf,
    pub profile_path: PathBuf,
    pub meta_path: PathBuf,
}

#[derive(Clone, Debug)]
pub struct DesktopSyncTarget<'a> {
    pub provider: &'a AgentProvider,
    pub mode: AgentMode,
    pub gateway_base_url: Option<&'a str>,
    pub gateway_api_key: Option<&'a str>,
}

pub fn is_supported_platform() -> bool {
    cfg!(any(target_os = "macos", windows, target_os = "linux"))
}

pub fn gateway_base_url(byok_v1_url: &str) -> String {
    let base = byok_v1_url.trim_end_matches('/');
    let root = base.strip_suffix("/v1").unwrap_or(base);
    format!("{root}{CLAUDE_DESKTOP_PROXY_PREFIX}")
}

/// Validates whether a model ID passes Claude Desktop's fail-all `inferenceModels` validator.
/// Non-Claude IDs or `[1m]` suffixes cause Claude Desktop to reject the entire model list.
pub fn is_claude_safe_model_id(model: &str) -> bool {
    let normalized = model.trim().to_ascii_lowercase();
    if normalized.contains("[1m]") {
        return false;
    }
    let Some(route_tail) = normalized
        .strip_prefix(ANTHROPIC_CLAUDE_ROUTE_PREFIX)
        .or_else(|| normalized.strip_prefix(CLAUDE_ROUTE_PREFIX))
    else {
        return false;
    };
    ["sonnet-", "opus-", "haiku-", "fable-"]
        .iter()
        .any(|prefix| {
            route_tail
                .strip_prefix(prefix)
                .is_some_and(|rest| !rest.is_empty())
        })
}

pub fn strip_1m_suffix(model: &str) -> &str {
    let trimmed = model.trim();
    if trimmed.len() > 4 && trimmed[trimmed.len() - 4..].eq_ignore_ascii_case("[1m]") {
        trimmed[..trimmed.len() - 4].trim_end()
    } else {
        trimmed
    }
}

fn has_1m_suffix(model: &str) -> bool {
    let trimmed = model.trim();
    trimmed.len() > 4 && trimmed[trimmed.len() - 4..].eq_ignore_ascii_case("[1m]")
}

fn is_pre_5_claude_haiku(upstream_model: &str) -> bool {
    let id = upstream_model.to_ascii_lowercase();
    ["haiku-4", "haiku-3", "-3-haiku", "-3-5-haiku", "-3.5-haiku"]
        .iter()
        .any(|old| id.contains(old))
}

fn claude_role_keyword(model: &str) -> Option<&'static str> {
    let normalized = model.to_ascii_lowercase();
    if normalized.contains("opus") {
        Some("opus")
    } else if normalized.contains("haiku") {
        Some("haiku")
    } else if normalized.contains("fable") {
        Some("fable")
    } else if normalized.contains("sonnet") {
        Some("sonnet")
    } else {
        None
    }
}

fn claude_role_rank(model: &str) -> usize {
    match claude_role_keyword(model) {
        Some("sonnet") => 0,
        Some("opus") => 1,
        Some("fable") => 2,
        Some("haiku") => 3,
        _ => 4,
    }
}

/// Returns whether syncing this provider to Claude Desktop requires our local `/byok/claude-desktop`
/// gateway (true for plugins, Gateway mode, non-Bearer auth, or any non-Claude model mapping).
pub fn requires_local_gateway(provider: &AgentProvider, mode: AgentMode) -> bool {
    if provider.is_official {
        return false;
    }
    if provider.is_plugin() || mode == AgentMode::Gateway {
        return true;
    }
    if provider.auth_field.trim() == "ANTHROPIC_API_KEY" {
        return true;
    }
    let slots = &provider.claude_slots;
    let configured_models = [
        slots.sonnet.model_id.as_str(),
        slots.opus.model_id.as_str(),
        slots.fable.model_id.as_str(),
        slots.haiku.model_id.as_str(),
        provider.model_id.as_str(),
    ]
    .into_iter()
    .map(strip_1m_suffix)
    .filter(|m| !m.is_empty())
    .collect::<Vec<_>>();
    configured_models
        .iter()
        .any(|m| !is_claude_safe_model_id(m))
}

/// Builds Claude Desktop-safe model routes from a Claude Code provider's 4 role slots + fallback.
pub fn desktop_model_routes(provider: &AgentProvider) -> Vec<DesktopModelRoute> {
    let slots = &provider.claude_slots;
    let role_entries: [(&str, &super::agents::ClaudeModelSlot); 4] = [
        (SONNET_ROUTE_ID, &slots.sonnet),
        (OPUS_ROUTE_ID, &slots.opus),
        (FABLE_ROUTE_ID, &slots.fable),
        (CURRENT_HAIKU_ROUTE_ID, &slots.haiku),
    ];

    let mut routes = Vec::new();
    let mut seen_route_ids = HashSet::new();

    for (default_route_id, slot) in role_entries {
        let upstream = strip_1m_suffix(&slot.model_id);
        if upstream.is_empty() {
            continue;
        }
        let supports_1m = slot.support_1m || has_1m_suffix(&slot.model_id);
        let route_id =
            if default_route_id == CURRENT_HAIKU_ROUTE_ID && is_pre_5_claude_haiku(upstream) {
                LEGACY_HAIKU_ROUTE_ID.to_owned()
            } else if is_claude_safe_model_id(upstream) && !seen_route_ids.contains(upstream) {
                upstream.to_owned()
            } else {
                default_route_id.to_owned()
            };
        if !seen_route_ids.insert(route_id.clone()) {
            continue;
        }
        let label_override = if !slot.display_name.trim().is_empty() {
            Some(slot.display_name.trim().to_owned())
        } else if upstream != route_id {
            Some(upstream.to_owned())
        } else {
            None
        };
        routes.push(DesktopModelRoute {
            route_id,
            upstream_model: upstream.to_owned(),
            label_override,
            supports_1m,
        });
    }

    if routes.is_empty() {
        let fallback = strip_1m_suffix(&provider.model_id);
        if !fallback.is_empty() {
            let supports_1m = has_1m_suffix(&provider.model_id);
            let route_id = if is_claude_safe_model_id(fallback) {
                fallback.to_owned()
            } else {
                SONNET_ROUTE_ID.to_owned()
            };
            let label_override = (fallback != route_id).then(|| fallback.to_owned());
            routes.push(DesktopModelRoute {
                route_id,
                upstream_model: fallback.to_owned(),
                label_override,
                supports_1m,
            });
        } else if !provider.is_plugin() {
            // Native direct/gateway provider with no explicit slot overrides: expose default roles.
            for route_id in [
                SONNET_ROUTE_ID,
                OPUS_ROUTE_ID,
                FABLE_ROUTE_ID,
                CURRENT_HAIKU_ROUTE_ID,
            ] {
                routes.push(DesktopModelRoute {
                    route_id: route_id.to_owned(),
                    upstream_model: route_id.to_owned(),
                    label_override: None,
                    supports_1m: false,
                });
            }
        }
    }

    routes.sort_by(|a, b| {
        claude_role_rank(&a.route_id)
            .cmp(&claude_role_rank(&b.route_id))
            .then_with(|| a.route_id.cmp(&b.route_id))
    });
    routes
}

/// Builds the Anthropic `/v1/models` response for Claude Desktop model discovery.
pub fn model_list_response(provider: &AgentProvider) -> Value {
    let routes = desktop_model_routes(provider);
    let data: Vec<Value> = routes
        .iter()
        .map(|route| {
            let mut item = json!({
                "type": "model",
                "id": route.route_id,
                "created_at": DEFAULT_CREATED_AT,
            });
            if route.supports_1m {
                item["supports1m"] = json!(true);
            }
            let desc = if route.supports_1m {
                format!("{} · {} · 1M", provider.name, route.upstream_model)
            } else {
                format!("{} · {}", provider.name, route.upstream_model)
            };
            item["description"] = json!(desc.chars().take(100).collect::<String>());
            item
        })
        .collect();
    let first_id = data
        .first()
        .and_then(|item| item.get("id"))
        .and_then(Value::as_str);
    let last_id = data
        .last()
        .and_then(|item| item.get("id"))
        .and_then(Value::as_str);
    json!({
        "data": data,
        "has_more": false,
        "first_id": first_id,
        "last_id": last_id,
    })
}

/// Resolves a Claude Desktop request's `model` field to the configured upstream model ID.
pub fn resolve_request_model(provider: &AgentProvider, requested_raw: &str) -> Option<String> {
    let requested = strip_1m_suffix(requested_raw);
    if requested.is_empty() {
        return None;
    }
    let routes = desktop_model_routes(provider);
    if let Some(exact) = routes.iter().find(|r| r.route_id == requested) {
        return Some(exact.upstream_model.clone());
    }
    if let Some(alias) = routes.iter().find(|r| {
        matches!(
            (r.route_id.as_str(), requested),
            (OPUS_ROUTE_ID, LEGACY_OPUS_ROUTE_ID)
                | (LEGACY_OPUS_ROUTE_ID, OPUS_ROUTE_ID)
                | (CURRENT_HAIKU_ROUTE_ID, LEGACY_HAIKU_ROUTE_ID)
                | (LEGACY_HAIKU_ROUTE_ID, CURRENT_HAIKU_ROUTE_ID)
        )
    }) {
        return Some(alias.upstream_model.clone());
    }
    if let Some(role) = claude_role_keyword(requested) {
        if let Some(matched) = routes
            .iter()
            .find(|r| claude_role_keyword(&r.route_id) == Some(role))
        {
            return Some(matched.upstream_model.clone());
        }
        if role == "fable" {
            if let Some(opus) = routes
                .iter()
                .find(|r| claude_role_keyword(&r.route_id) == Some("opus"))
            {
                return Some(opus.upstream_model.clone());
            }
        }
        if role == "haiku" {
            let subagent = strip_1m_suffix(&provider.claude_slots.subagent.model_id);
            if !subagent.is_empty() {
                return Some(subagent.to_owned());
            }
        }
    }
    let fallback = strip_1m_suffix(&provider.model_id);
    if !fallback.is_empty() {
        return Some(fallback.to_owned());
    }
    routes.first().map(|r| r.upstream_model.clone())
}

pub fn status() -> ClaudeDesktopStatus {
    if !is_supported_platform() {
        return ClaudeDesktopStatus {
            supported: false,
            installed: false,
            configured: false,
            applied_id: None,
            profile_path: None,
            actual_base_url: None,
        };
    }
    let Ok(paths) = current_platform_paths() else {
        return ClaudeDesktopStatus {
            supported: false,
            installed: false,
            configured: false,
            applied_id: None,
            profile_path: None,
            actual_base_url: None,
        };
    };
    status_in(&paths, app_install_markers().as_deref())
}

pub fn status_in(
    paths: &ClaudeDesktopPaths,
    app_markers: Option<&[PathBuf]>,
) -> ClaudeDesktopStatus {
    let applied_id = read_applied_id(&paths.meta_path);
    let profile = read_json_object(&paths.profile_path).unwrap_or_else(|_| json!({}));
    let configured =
        meta_has_profile_entry(&paths.meta_path) || profile.get("inferenceProvider").is_some();
    let actual_base_url = profile
        .get("inferenceGatewayBaseUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned);
    let detected = match app_markers {
        Some(markers) => markers.iter().any(|m| m.is_dir()),
        None => paths.normal_config_path.parent().is_some_and(Path::is_dir),
    };
    ClaudeDesktopStatus {
        supported: true,
        installed: configured || detected,
        configured,
        applied_id,
        profile_path: Some(paths.profile_path.to_string_lossy().into_owned()),
        actual_base_url,
    }
}

pub fn apply(target: Option<&DesktopSyncTarget<'_>>) -> Result<()> {
    if !is_supported_platform() {
        return Ok(());
    }
    let paths = current_platform_paths()?;
    match target {
        Some(t) if !t.provider.is_official => apply_in(&paths, t),
        _ => reset_in(&paths),
    }
}

pub fn apply_in(paths: &ClaudeDesktopPaths, target: &DesktopSyncTarget<'_>) -> Result<()> {
    let use_gateway = requires_local_gateway(target.provider, target.mode);
    let (base_url, api_key, discovery_enabled) = if use_gateway {
        let gw = target
            .gateway_base_url
            .filter(|v| !v.trim().is_empty())
            .ok_or_else(|| Error::Config("local gateway address is not available".into()))?;
        let key = target
            .gateway_api_key
            .filter(|v| !v.trim().is_empty())
            .ok_or_else(|| Error::Config("external API key is not available".into()))?;
        (gateway_base_url(gw), key.trim().to_owned(), true)
    } else {
        let base = target.provider.base_url.trim().trim_end_matches('/');
        if base.is_empty() {
            return Err(Error::Config("直连模式需要填写服务器地址".into()));
        }
        let key = target.provider.api_key.trim();
        if key.is_empty() {
            return Err(Error::Config("直连模式需要填写 API Key".into()));
        }
        (base.to_owned(), key.to_owned(), false)
    };

    let routes = desktop_model_routes(target.provider);
    if routes.is_empty() {
        return Err(Error::Config(
            "Claude Desktop 同步至少需要配置一个模型".into(),
        ));
    }

    write_deployment_mode(&paths.normal_config_path, "3p")?;
    write_deployment_mode(&paths.threep_config_path, "3p")?;

    let mut profile = read_json_object(&paths.profile_path)?;
    let obj = profile.as_object_mut().ok_or_else(|| {
        Error::Config(format!(
            "{} must be a JSON object",
            paths.profile_path.display()
        ))
    })?;
    for key in PROFILE_FLOOR_KEYS {
        obj.remove(*key);
    }
    obj.entry("coworkEgressAllowedHosts".to_owned())
        .or_insert_with(|| json!(["*"]));
    obj.entry("disableDeploymentModeChooser".to_owned())
        .or_insert_with(|| json!(true));
    obj.insert("inferenceProvider".into(), json!("gateway"));
    obj.insert("inferenceGatewayBaseUrl".into(), json!(base_url));
    obj.insert("inferenceGatewayApiKey".into(), json!(api_key));
    obj.insert("inferenceGatewayAuthScheme".into(), json!("bearer"));
    obj.insert(
        "inferenceModels".into(),
        Value::Array(routes.iter().map(inference_model_json).collect()),
    );
    if discovery_enabled {
        obj.insert("modelDiscoveryEnabled".into(), json!(true));
    }
    write_json_object(&paths.profile_path, &profile)?;
    update_meta(&paths.meta_path, true)?;
    Ok(())
}

pub fn reset() -> Result<()> {
    if !is_supported_platform() {
        return Ok(());
    }
    let paths = current_platform_paths()?;
    reset_in(&paths)
}

pub fn reset_in(paths: &ClaudeDesktopPaths) -> Result<()> {
    if paths.normal_config_path.is_file() {
        write_deployment_mode(&paths.normal_config_path, "1p")?;
    }
    if paths.threep_config_path.is_file() {
        write_deployment_mode(&paths.threep_config_path, "1p")?;
    }
    if paths.meta_path.is_file() {
        update_meta(&paths.meta_path, false)?;
    }
    if paths.profile_path.is_file() {
        let mut profile = read_json_object(&paths.profile_path)?;
        if let Some(obj) = profile.as_object_mut() {
            for key in PROFILE_FLOOR_KEYS {
                obj.remove(*key);
            }
        }
        write_json_object(&paths.profile_path, &profile)?;
    }
    Ok(())
}

fn inference_model_json(route: &DesktopModelRoute) -> Value {
    if route.supports_1m || route.label_override.is_some() {
        let mut item = json!({ "name": route.route_id });
        if let Some(label) = route.label_override.as_deref() {
            item["labelOverride"] = json!(label);
        }
        if route.supports_1m {
            item["supports1m"] = json!(true);
            item["prefer1m"] = json!(true);
        }
        item
    } else {
        Value::String(route.route_id.clone())
    }
}

fn write_deployment_mode(path: &Path, mode: &str) -> Result<()> {
    let mut root = read_json_object(path)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| Error::Config(format!("{} must be a JSON object", path.display())))?;
    obj.insert("deploymentMode".into(), json!(mode));
    write_json_object(path, &root)
}

fn update_meta(path: &Path, applied: bool) -> Result<()> {
    let mut root = read_json_object(path)?;
    let obj = root
        .as_object_mut()
        .ok_or_else(|| Error::Config(format!("{} must be a JSON object", path.display())))?;
    let is_ours = |entry: &Value| entry.get("id").and_then(Value::as_str) == Some(PROFILE_ID);

    if applied {
        let entries = obj
            .entry("entries".to_owned())
            .or_insert_with(|| Value::Array(Vec::new()))
            .as_array_mut()
            .ok_or_else(|| {
                Error::Config(format!("entries in {} must be an array", path.display()))
            })?;
        match entries.iter_mut().find(|entry| is_ours(entry)) {
            Some(Value::Object(entry)) => {
                entry.insert("name".into(), json!(PROFILE_NAME));
            }
            _ => entries.push(json!({ "id": PROFILE_ID, "name": PROFILE_NAME })),
        }
        obj.insert("appliedId".into(), json!(PROFILE_ID));
    } else {
        let next_id = if let Some(entries) = obj.get_mut("entries").and_then(Value::as_array_mut) {
            entries.retain(|entry| !is_ours(entry));
            entries
                .iter()
                .find_map(|entry| entry.get("id").and_then(Value::as_str))
                .map(str::to_owned)
        } else {
            None
        };
        if obj.get("appliedId").and_then(Value::as_str) == Some(PROFILE_ID) {
            match next_id {
                Some(next) => {
                    obj.insert("appliedId".into(), json!(next));
                }
                None => {
                    obj.remove("appliedId");
                }
            }
        }
    }
    write_json_object(path, &root)
}

fn read_json_object(path: &Path) -> Result<Value> {
    match fs::read_to_string(path) {
        Ok(raw) if !raw.trim().is_empty() => serde_json::from_str::<Value>(&raw)
            .map_err(|e| Error::Config(format!("invalid {}: {e}", path.display()))),
        _ => Ok(Value::Object(Map::new())),
    }
}

fn write_json_object(path: &Path, value: &Value) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    fs::write(path, serde_json::to_string_pretty(value)? + "\n")?;
    Ok(())
}

fn read_applied_id(path: &Path) -> Option<String> {
    read_json_object(path).ok().and_then(|v| {
        v.get("appliedId")
            .and_then(Value::as_str)
            .map(str::to_owned)
    })
}

fn meta_has_profile_entry(path: &Path) -> bool {
    read_json_object(path)
        .ok()
        .and_then(|v| v.get("entries").and_then(Value::as_array).cloned())
        .is_some_and(|entries| {
            entries
                .iter()
                .any(|entry| entry.get("id").and_then(Value::as_str) == Some(PROFILE_ID))
        })
}

pub fn paths_from_dirs(normal_dir: PathBuf, threep_dir: PathBuf) -> ClaudeDesktopPaths {
    let config_library_path = threep_dir.join(CONFIG_LIBRARY_DIR);
    let profile_path = config_library_path.join(format!("{PROFILE_ID}.json"));
    let meta_path = config_library_path.join("_meta.json");
    ClaudeDesktopPaths {
        normal_config_path: normal_dir.join(CONFIG_FILE),
        threep_config_path: threep_dir.join(CONFIG_FILE),
        config_library_path,
        profile_path,
        meta_path,
    }
}

#[allow(clippy::needless_return)]
fn current_platform_paths() -> Result<ClaudeDesktopPaths> {
    let home = dirs::home_dir()
        .ok_or_else(|| Error::Config("cannot determine user home directory".into()))?;
    #[cfg(target_os = "macos")]
    {
        let app_support = home.join("Library").join("Application Support");
        return Ok(paths_from_dirs(
            app_support.join("Claude"),
            app_support.join("Claude-3p"),
        ));
    }
    #[cfg(windows)]
    {
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .unwrap_or_else(|| home.join("AppData").join("Local"));
        return Ok(paths_from_dirs(
            local_app_data.join("Claude"),
            local_app_data.join("Claude-3p"),
        ));
    }
    #[cfg(target_os = "linux")]
    {
        let config_dir = std::env::var_os("XDG_CONFIG_HOME")
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| home.join(".config"));
        return Ok(paths_from_dirs(
            config_dir.join("Claude"),
            config_dir.join("Claude-3p"),
        ));
    }
    #[cfg(not(any(target_os = "macos", windows, target_os = "linux")))]
    {
        let _ = home;
        Err(Error::Config(
            "Claude Desktop 3P is not supported on this platform".into(),
        ))
    }
}

#[allow(clippy::needless_return)]
fn app_install_markers() -> Option<Vec<PathBuf>> {
    #[cfg(target_os = "macos")]
    {
        let mut markers = vec![PathBuf::from("/Applications/Claude.app")];
        if let Some(home) = dirs::home_dir() {
            markers.push(home.join("Applications").join("Claude.app"));
        }
        return Some(markers);
    }
    #[cfg(windows)]
    {
        let local_app_data = std::env::var_os("LOCALAPPDATA")
            .map(PathBuf::from)
            .or_else(|| dirs::home_dir().map(|h| h.join("AppData").join("Local")));
        return local_app_data.map(|dir| {
            vec![
                dir.join("Packages").join(WINDOWS_MSIX_PACKAGE),
                dir.join("Claude"),
            ]
        });
    }
    #[cfg(not(any(target_os = "macos", windows)))]
    {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::local_app::agents::{ClaudeFlags, ClaudeModelSlot, ClaudeSlots};

    fn sample_plugin_provider() -> AgentProvider {
        AgentProvider {
            id: "plugin:workbuddy".into(),
            name: "WorkBuddy CN".into(),
            is_official: false,
            plugin_id: "workbuddy".into(),
            base_url: String::new(),
            api_key: String::new(),
            auth_field: "ANTHROPIC_AUTH_TOKEN".into(),
            model_id: String::new(),
            claude_slots: ClaudeSlots {
                sonnet: ClaudeModelSlot {
                    display_name: "Hy4 Flash (Free)".into(),
                    model_id: "plugin:workbuddy/default/hy4-flash".into(),
                    support_1m: true,
                },
                opus: ClaudeModelSlot {
                    display_name: "Hy4 Pro".into(),
                    model_id: "plugin:workbuddy/default/hy4-pro".into(),
                    support_1m: false,
                },
                fable: ClaudeModelSlot::default(),
                haiku: ClaudeModelSlot {
                    display_name: "Hy4 Mini".into(),
                    model_id: "plugin:workbuddy/default/hy4-mini".into(),
                    support_1m: false,
                },
                subagent: ClaudeModelSlot {
                    display_name: String::new(),
                    model_id: "plugin:workbuddy/default/hy4-mini".into(),
                    support_1m: false,
                },
            },
            claude_flags: ClaudeFlags::default(),
            reasoning_effort: String::new(),
            codex_1m: false,
            codex_compact_limit: None,
            wire_protocol: "anthropic".into(),
            notes: String::new(),
            raw_config: String::new(),
        }
    }

    #[test]
    fn non_claude_and_1m_models_project_as_claude_safe_routes_with_prefer_1m() {
        let dir = tempfile::tempdir().unwrap();
        let paths = paths_from_dirs(dir.path().join("Claude"), dir.path().join("Claude-3p"));
        fs::create_dir_all(paths.normal_config_path.parent().unwrap()).unwrap();
        fs::write(&paths.normal_config_path, r#"{"mcpServers":{"foo":{}}}"#).unwrap();
        fs::create_dir_all(paths.profile_path.parent().unwrap()).unwrap();
        fs::write(
            &paths.profile_path,
            r#"{"coworkEgressAllowedHosts":["example.com"],"userPref":true}"#,
        )
        .unwrap();

        let provider = sample_plugin_provider();
        apply_in(
            &paths,
            &DesktopSyncTarget {
                provider: &provider,
                mode: AgentMode::Direct,
                gateway_base_url: Some("http://127.0.0.1:60042/byok/v1"),
                gateway_api_key: Some("q1-secret"),
            },
        )
        .unwrap();

        let normal: Value =
            serde_json::from_str(&fs::read_to_string(&paths.normal_config_path).unwrap()).unwrap();
        assert_eq!(normal["deploymentMode"], "3p");
        assert!(normal.get("mcpServers").is_some());

        let profile: Value =
            serde_json::from_str(&fs::read_to_string(&paths.profile_path).unwrap()).unwrap();
        assert_eq!(profile["inferenceProvider"], "gateway");
        assert_eq!(
            profile["inferenceGatewayBaseUrl"],
            "http://127.0.0.1:60042/byok/claude-desktop"
        );
        assert_eq!(profile["inferenceGatewayApiKey"], "q1-secret");
        assert_eq!(profile["modelDiscoveryEnabled"], true);
        // Existing seed key & user key must be preserved.
        assert_eq!(profile["coworkEgressAllowedHosts"], json!(["example.com"]));
        assert_eq!(profile["userPref"], true);
        assert_eq!(profile["disableDeploymentModeChooser"], true);

        let models = profile["inferenceModels"].as_array().unwrap();
        assert_eq!(models.len(), 3);
        assert_eq!(models[0]["name"], "claude-sonnet-5");
        assert_eq!(models[0]["labelOverride"], "Hy4 Flash (Free)");
        assert_eq!(models[0]["supports1m"], true);
        assert_eq!(models[0]["prefer1m"], true);
        assert_eq!(models[1]["name"], "claude-opus-5");
        assert_eq!(models[2]["name"], "claude-haiku-5-5");
        assert!(models
            .iter()
            .all(|m| is_claude_safe_model_id(m["name"].as_str().unwrap())));

        let meta: Value =
            serde_json::from_str(&fs::read_to_string(&paths.meta_path).unwrap()).unwrap();
        assert_eq!(meta["appliedId"], PROFILE_ID);
        assert_eq!(meta["entries"][0]["id"], PROFILE_ID);

        // Reset restores 1p, removes our meta entry, and strips secrets while keeping userPref.
        reset_in(&paths).unwrap();
        let normal_after: Value =
            serde_json::from_str(&fs::read_to_string(&paths.normal_config_path).unwrap()).unwrap();
        assert_eq!(normal_after["deploymentMode"], "1p");
        let profile_after: Value =
            serde_json::from_str(&fs::read_to_string(&paths.profile_path).unwrap()).unwrap();
        assert!(profile_after.get("inferenceGatewayApiKey").is_none());
        assert!(profile_after.get("inferenceProvider").is_none());
        assert_eq!(profile_after["userPref"], true);
        let meta_after: Value =
            serde_json::from_str(&fs::read_to_string(&paths.meta_path).unwrap()).unwrap();
        assert!(meta_after.get("appliedId").is_none());
        assert!(meta_after["entries"].as_array().unwrap().is_empty());
    }

    #[test]
    fn resolves_claude_desktop_route_ids_aliases_and_role_fallbacks() {
        let provider = sample_plugin_provider();
        assert_eq!(
            resolve_request_model(&provider, "claude-sonnet-5[1m]").as_deref(),
            Some("plugin:workbuddy/default/hy4-flash")
        );
        assert_eq!(
            resolve_request_model(&provider, "claude-opus-4-8").as_deref(),
            Some("plugin:workbuddy/default/hy4-pro")
        );
        assert_eq!(
            resolve_request_model(&provider, "claude-fable-5").as_deref(),
            Some("plugin:workbuddy/default/hy4-pro")
        );
        assert_eq!(
            resolve_request_model(&provider, "claude-haiku-4-5-20251001").as_deref(),
            Some("plugin:workbuddy/default/hy4-mini")
        );
    }

    #[test]
    fn direct_mode_with_native_claude_models_writes_direct_gateway_without_discovery() {
        let dir = tempfile::tempdir().unwrap();
        let paths = paths_from_dirs(dir.path().join("Claude"), dir.path().join("Claude-3p"));
        let provider = AgentProvider {
            id: "custom-1".into(),
            name: "Anthropic Proxy".into(),
            is_official: false,
            plugin_id: String::new(),
            base_url: "https://proxy.example.com".into(),
            api_key: "sk-direct".into(),
            auth_field: "ANTHROPIC_AUTH_TOKEN".into(),
            model_id: String::new(),
            claude_slots: ClaudeSlots {
                sonnet: ClaudeModelSlot {
                    display_name: String::new(),
                    model_id: "claude-sonnet-4-6".into(),
                    support_1m: false,
                },
                ..ClaudeSlots::default()
            },
            claude_flags: ClaudeFlags::default(),
            reasoning_effort: String::new(),
            codex_1m: false,
            codex_compact_limit: None,
            wire_protocol: "anthropic".into(),
            notes: String::new(),
            raw_config: String::new(),
        };
        assert!(!requires_local_gateway(&provider, AgentMode::Direct));
        apply_in(
            &paths,
            &DesktopSyncTarget {
                provider: &provider,
                mode: AgentMode::Direct,
                gateway_base_url: None,
                gateway_api_key: None,
            },
        )
        .unwrap();

        let profile: Value =
            serde_json::from_str(&fs::read_to_string(&paths.profile_path).unwrap()).unwrap();
        assert_eq!(
            profile["inferenceGatewayBaseUrl"],
            "https://proxy.example.com"
        );
        assert_eq!(profile["inferenceGatewayApiKey"], "sk-direct");
        assert!(profile.get("modelDiscoveryEnabled").is_none());
        assert_eq!(profile["inferenceModels"], json!(["claude-sonnet-4-6"]));
    }
}
