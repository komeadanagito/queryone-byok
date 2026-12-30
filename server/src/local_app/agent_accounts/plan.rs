//! Derives each account's subscription from its own provider metadata.
use super::{
    format::{claims, grok_login},
    Entry, Tool,
};
use super::{native::Snapshot, storage, Accounts};
use crate::local_app::agent_quota::{
    claude_plan_label, codex_plan_label, parse_go_usage, ProviderQuota,
};
use serde_json::Value;
use std::time::Duration;

fn plan(value: &Value) -> Option<&str> {
    let raw = value.as_str()?;
    if raw.contains(char::is_control) || raw.chars().count() > 48 {
        return None;
    }
    let label = raw.trim();
    (!label.is_empty()
        && label
            .chars()
            .all(|c| c.is_alphanumeric() || " ._+-()/".contains(c)))
    .then_some(label)
}

fn metadata(value: &Value) -> Option<&str> {
    [
        "plan_label",
        "plan_type",
        "planType",
        "plan",
        "subscriptionType",
        "subscription_type",
        "subscriptionTierDisplay",
        "subscriptionTier",
        "subscription_tier",
    ]
    .iter()
    .find_map(|field| plan(&value[*field]))
}

fn openai(value: &Value) -> Option<&str> {
    plan(&value["https://api.openai.com/auth"]["chatgpt_plan_type"])
        .or_else(|| plan(&value["chatgpt_plan_type"]))
        .or_else(|| metadata(value))
}

fn grok(plan: &str) -> String {
    match plan {
        "SuperGrokPro" => "SuperGrok Pro",
        "SuperGrokHeavy" => "SuperGrok Heavy",
        _ => plan,
    }
    .to_owned()
}

pub(super) fn label(tool: Tool, entry: &Entry) -> Option<String> {
    let raw = &entry.data;
    match tool {
        Tool::Codex => {
            let tokens = &raw["tokens"];
            let access = claims(&tokens["access_token"]).unwrap_or_default();
            let id = claims(&tokens["id_token"]).unwrap_or_default();
            codex_plan_label(
                openai(&access)
                    .or_else(|| openai(&id))
                    .or_else(|| openai(tokens))
                    .or_else(|| openai(raw)),
            )
        }
        Tool::ClaudeCode => {
            claude_plan_label(metadata(raw).or_else(|| entry.profile.as_ref().and_then(metadata)))
        }
        Tool::Opencode => {
            let token = claims(&raw["access"]).unwrap_or_default();
            let plan = metadata(raw)
                .or_else(|| metadata(&raw["metadata"]))
                .or_else(|| openai(&token));
            match entry.provider.as_str() {
                "opencode-go" => plan.map(|name| {
                    match name.to_ascii_lowercase().as_str() {
                        "go" => "OpenCode Go",
                        "plus" | "go_plus" | "go plus" => "OpenCode Go Plus",
                        "teams" | "go_teams" | "go teams" => "OpenCode Go Teams",
                        _ => name,
                    }
                    .to_owned()
                }),
                "openai" => codex_plan_label(plan),
                "anthropic" => claude_plan_label(plan),
                "xai" | "grok" => plan.map(grok),
                _ => plan.map(str::to_owned),
            }
        }
        Tool::Grok => {
            let login = grok_login(raw)?;
            let token = claims(&login["key"]).unwrap_or_default();
            metadata(login).or_else(|| metadata(&token)).map(grok)
        }
    }
}

const GROK_BILLING: &str = "https://cli-chat-proxy.grok.com/v1/billing?format=credits";
const GO_USAGE: &str = "https://opencode.ai/inference/go/v1/usage";

fn billing_client() -> Option<reqwest::Client> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(5))
        .build()
        .ok()
}

impl Accounts {
    pub(crate) async fn go_usage(
        &self,
        provider_id: &str,
        account: Option<&str>,
    ) -> Option<ProviderQuota> {
        self.go_usage_from(provider_id, account, GO_USAGE).await
    }

    pub(super) async fn go_usage_from(
        &self,
        provider_id: &str,
        account: Option<&str>,
        endpoint: &str,
    ) -> Option<ProviderQuota> {
        if self.tool != Tool::Opencode {
            return None;
        }
        let current = Snapshot::read(self)
            .ok()?
            .entries(self.tool)
            .ok()?
            .into_iter()
            .find(|e| {
                e.provider == "opencode-go" && e.api_key && account.is_none_or(|id| id == e.id)
            })?;
        let response = billing_client()?
            .get(endpoint)
            .bearer_auth(current.data["key"].as_str()?)
            .send()
            .await
            .ok()?;
        if matches!(response.status().as_u16(), 401 | 403) {
            self.cache_plan(&current, None);
            return Some(ProviderQuota::error(
                provider_id,
                "unauthorized",
                "OpenCode Go",
            ));
        }
        // Only a successful usage response establishes Go access. It doesn't
        // distinguish the Plus and Teams tiers, so keep any explicit plan.
        if response.status().is_success() {
            if let Some(mut usage) =
                parse_go_usage(provider_id, &response.json::<Value>().await.ok()?)
            {
                if let Some(plan) = label(self.tool, &current) {
                    usage.plan_label = Some(plan);
                }
                self.cache_plan(&current, usage.plan_label.as_deref());
                return Some(usage);
            }
        }
        Some(ProviderQuota::error(
            provider_id,
            "unavailable",
            "OpenCode Go",
        ))
    }

    pub(crate) async fn grok_plan(&self, id: &str) -> Option<String> {
        self.grok_plan_from(id, GROK_BILLING).await
    }

    pub(super) async fn grok_plan_from(&self, id: &str, endpoint: &str) -> Option<String> {
        if self.tool != Tool::Grok {
            return None;
        }
        let current = Snapshot::read(self)
            .ok()?
            .entries(self.tool)
            .ok()?
            .into_iter()
            .find(|e| e.id == id)?;
        let login = grok_login(&current.data)?;
        // External issuers can also write a Grok profile. Only use a live xAI
        // credential for billing. Never probe saved logins or forward redirects.
        if login["auth_mode"] != "oidc"
            || login["oidc_issuer"].as_str()?.trim_end_matches('/') != "https://auth.x.ai"
        {
            return None;
        }
        let response = billing_client()?
            .get(endpoint)
            .header("accept", "application/json")
            .header("x-xai-token-auth", "xai-grok-cli")
            .bearer_auth(login["key"].as_str()?)
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let body = response.json::<Value>().await.ok()?;
        let info = body.get("config").unwrap_or(&body);
        let label = plan(&info["subscriptionTierDisplay"])
            .or_else(|| plan(&info["subscription_tier_display"]))
            .or_else(|| metadata(info))
            .or_else(|| plan(&info["product"]))
            .map(grok)?;
        self.cache_plan(&current, Some(&label));
        Some(label)
    }

    fn cache_plan(&self, original: &Entry, label: Option<&str>) {
        // An in-flight response must not bring back a removed account or
        // replace a credential that was refreshed in a different window.
        let Ok(_guard) = storage::lock(&self.vault.with_extension("lock")) else {
            return;
        };
        let Ok(mut saved) = storage::load(&self.vault) else {
            return;
        };
        let Some(entry) = saved
            .iter_mut()
            .find(|s| s.id == original.id && s.data == original.data)
        else {
            return;
        };
        if entry.billing_plan.as_deref() != label {
            entry.billing_plan = label.map(str::to_owned);
            let _ = storage::save(&self.vault, &saved);
        }
    }
}
