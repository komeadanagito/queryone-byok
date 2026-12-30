//! Validates native CLI credential formats and projects only display metadata.
use super::{Failure, Result, Tool};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Clone, Serialize, Deserialize)]
pub(super) struct Entry {
    pub id: String,
    pub provider: String,
    pub name: String,
    pub api_key: bool,
    pub data: Value,
    pub profile: Option<Value>,
    pub billing_plan: Option<String>,
}

#[derive(Debug, Serialize)]
pub(crate) struct Summary {
    pub id: String,
    pub name: String,
    pub provider: String,
    pub plan_label: Option<String>,
    pub api_key: bool,
    pub active: bool,
    pub saved: bool,
}

impl Entry {
    pub(super) fn new(
        provider: &str,
        data: Value,
        api_key: bool,
        identity: &str,
        label: Option<&str>,
    ) -> Self {
        // Token rotation must not lose a rename. Only use a stable identity when it
        // distinguishes different users sharing the same workspace.
        let digest = Sha256::digest(format!("{provider}\0{api_key}\0{identity}").as_bytes());
        let id = hex::encode(&digest[..16]);
        let name = label
            .filter(|s| s.contains('@') && s.len() <= 160 && !s.contains(char::is_whitespace))
            .map(str::to_owned)
            .unwrap_or_else(|| {
                format!(
                    "{} · {}",
                    if api_key { "API Key" } else { "OAuth" },
                    &id[..6]
                )
            });
        Self {
            id,
            name,
            provider: provider.to_string(),
            api_key,
            data,
            profile: None,
            billing_plan: None,
        }
    }

    pub fn summary(&self, tool: Tool, active: bool, saved: bool) -> Summary {
        Summary {
            id: self.id.clone(),
            name: self.name.clone(),
            provider: self.provider.clone(),
            plan_label: self
                .billing_plan
                .clone()
                .or_else(|| super::plan::label(tool, self)),
            api_key: self.api_key,
            active,
            saved,
        }
    }

    pub fn apply(&self, tool: Tool, root: &mut Value) {
        match tool {
            Tool::Codex => *root = self.data.clone(),
            Tool::ClaudeCode => root["claudeAiOauth"] = self.data.clone(),
            Tool::Opencode => root[&self.provider] = self.data.clone(),
            Tool::Grok => *root = self.data.clone(),
        }
    }
}

pub(super) fn object(bytes: &[u8]) -> Result<Value> {
    let value: Value =
        serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(bytes))
            .map_err(|_| Failure::InvalidFile)?;
    value
        .is_object()
        .then_some(value)
        .ok_or(Failure::InvalidFile)
}

fn text(value: &Value) -> Option<&str> {
    value
        .as_str()
        .filter(|s| !s.is_empty() && !s.contains(char::is_whitespace))
}

// Claims are display hints only. Authentication and refresh belong to the CLI.
pub(super) fn claims(token: &Value) -> Option<Value> {
    let mut parts = text(token)?.split('.');
    if parts.next()?.is_empty() {
        return None;
    }
    let payload = parts.next()?;
    if parts.next().is_none() || parts.next().is_some() {
        return None;
    }
    let obj: Value = serde_json::from_slice(&URL_SAFE_NO_PAD.decode(payload).ok()?).ok()?;
    obj.is_object().then_some(obj)
}

fn codex(root: &Value) -> Result<Entry> {
    let mode = root["auth_mode"].as_str();
    if !root["auth_mode"].is_null() && mode.is_none() {
        return Err(Failure::InvalidFile);
    }
    if let Some(key) = text(&root["OPENAI_API_KEY"]) {
        if mode.is_some_and(|m| m != "apikey") || !root["tokens"].is_null() {
            return Err(Failure::InvalidFile);
        }
        return Ok(Entry::new("Codex", root.clone(), true, key, None));
    }
    let tokens = &root["tokens"];
    let access = text(&tokens["access_token"]).ok_or(Failure::InvalidFile)?;
    if mode.is_some_and(|m| m != "chatgpt") || !root["OPENAI_API_KEY"].is_null() {
        return Err(Failure::InvalidFile);
    }
    text(&tokens["refresh_token"]).ok_or(Failure::InvalidFile)?;
    let info = claims(&tokens["id_token"]).ok_or(Failure::InvalidFile)?;
    let email = text(&info["email"]);
    let user = text(&info["sub"]).or(email);
    let account = text(&tokens["account_id"])
        .or_else(|| text(&info["https://api.openai.com/auth"]["chatgpt_account_id"]));
    let identity = user.map(|user| format!("{}\0{user}", account.unwrap_or_default()));
    Ok(Entry::new(
        "Codex",
        root.clone(),
        false,
        identity.as_deref().unwrap_or(access),
        email,
    ))
}

fn claude(oauth: &Value, profile: Option<&Value>) -> Result<Entry> {
    let access = text(&oauth["accessToken"]).ok_or(Failure::InvalidFile)?;
    if !oauth["expiresAt"].is_null() && !oauth["expiresAt"].is_number() {
        return Err(Failure::InvalidFile);
    }
    let info = profile.filter(|v| v.is_object());
    let identity = info.and_then(|v| {
        Some(format!(
            "{}\0{}",
            text(&v["accountUuid"])?,
            text(&v["organizationUuid"]).unwrap_or_default()
        ))
    });
    let mut entry = Entry::new(
        "Claude Code",
        oauth.clone(),
        false,
        identity.as_deref().unwrap_or(access),
        info.and_then(|v| text(&v["emailAddress"])),
    );
    entry.profile = info.cloned();
    Ok(entry)
}

pub(super) fn opencode(provider: &str, value: &Value) -> Result<Entry> {
    if provider.is_empty()
        || provider.len() > 128
        || matches!(provider, "__proto__" | "prototype" | "constructor")
        || !provider
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"_.-".contains(&c))
    {
        return Err(Failure::InvalidFile);
    }
    // Never accept command-backed credentials from a file chosen for import.
    match value["type"].as_str() {
        Some("api") => {
            let key = text(&value["key"]).ok_or(Failure::InvalidFile)?;
            Ok(Entry::new(provider, value.clone(), true, key, None))
        }
        Some("oauth") if text(&value["refresh"]).is_some() && value["expires"].is_number() => {
            let token = text(&value["access"]).ok_or(Failure::InvalidFile)?;
            let payload = claims(&value["access"]).unwrap_or_default();
            let user = text(&payload["sub"])
                .map(|s| format!("{}\0{s}", text(&value["accountId"]).unwrap_or_default()));
            Ok(Entry::new(
                provider,
                value.clone(),
                false,
                user.as_deref().unwrap_or(token),
                text(&payload["email"]),
            ))
        }
        _ => Err(Failure::InvalidFile),
    }
}

fn grok(root: &Value) -> Result<Entry> {
    let scopes = root.as_object().ok_or(Failure::InvalidFile)?;
    for data in scopes.values() {
        if text(&data["key"]).is_none()
            || !matches!(
                text(&data["auth_mode"]),
                Some("oidc" | "api_key" | "web_login" | "grok" | "external")
            )
            || !data["user_id"].is_string()
            || text(&data["create_time"])
                .and_then(|v| chrono::DateTime::parse_from_rfc3339(v).ok())
                .is_none()
        {
            return Err(Failure::InvalidFile);
        }
    }
    let first = grok_login(root).ok_or(Failure::InvalidFile)?;
    let user = text(&first["user_id"]).filter(|_| first["auth_mode"] != "api_key");
    let key = text(&first["key"]).ok_or(Failure::InvalidFile)?;
    Ok(Entry::new(
        "Grok",
        root.clone(),
        first["auth_mode"] == "api_key",
        user.unwrap_or(key),
        text(&first["email"]),
    ))
}

pub(super) fn grok_login(root: &Value) -> Option<&Value> {
    let scopes = root.as_object()?;
    scopes
        .values()
        .find(|data| data["auth_mode"] != "api_key")
        .or_else(|| scopes.values().next())
}

pub(super) fn entries(
    tool: Tool,
    root: &Value,
    profile: Option<&Value>,
    importing: bool,
) -> Result<Vec<Entry>> {
    let obj = root.as_object().ok_or(Failure::InvalidFile)?;
    if !importing && obj.is_empty() {
        return Ok(vec![]);
    }
    let found = match tool {
        Tool::Codex if !importing && root == &json!({"OPENAI_API_KEY":null}) => vec![],
        Tool::Codex => vec![codex(root)?],
        Tool::ClaudeCode if obj.contains_key("claudeAiOauth") => {
            vec![claude(&root["claudeAiOauth"], profile)?]
        }
        Tool::ClaudeCode if importing => vec![claude(root, None)?],
        Tool::ClaudeCode => vec![],
        Tool::Opencode => obj
            .iter()
            .filter(|(_, value)| importing || value["type"] != "wellknown")
            .map(|(provider, value)| opencode(provider, value))
            .collect::<Result<Vec<_>>>()?,
        Tool::Grok => vec![grok(root)?],
    };
    if importing && found.is_empty() {
        return Err(Failure::InvalidFile);
    }
    Ok(found)
}
