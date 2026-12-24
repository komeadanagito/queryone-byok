//! Keeps the last measured model window separate from cumulative billing totals.
use super::{pb, Serialize, Value};

#[derive(Default, Serialize, PartialEq)]
pub(in crate::remote) struct Context {
    used: Option<u64>,
    limit: Option<u64>,
    pub(in crate::remote) mcp: Option<Vec<String>>,
    pub(in crate::remote) skills: Option<Vec<String>>,
    categories: Vec<(String, u64)>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(in crate::remote) catalog: Option<Catalog>,
}

#[derive(Default, Serialize, PartialEq)]
pub(in crate::remote) struct Catalog {
    pub(in crate::remote) tools: Option<usize>,
    pub(in crate::remote) skills: Option<usize>,
    pub(in crate::remote) files: Vec<(String, u64)>,
    pub(in crate::remote) compact: Option<u64>,
    pub(in crate::remote) automatic: bool,
}

impl Context {
    pub(in crate::remote) fn measure(&mut self, used: Option<u64>, limit: Option<u64>) {
        if used.is_some() {
            self.used = used;
            self.limit = limit.filter(|n| *n > 0);
        }
    }

    pub(in crate::remote) fn codex(&mut self, usage: &Value, limit: Option<u64>) {
        let count =
            |live: &str, saved: &str| usage[live].as_u64().or_else(|| usage[saved].as_u64());
        let Some(total) = count("totalTokens", "total_tokens") else {
            return;
        };
        self.measure(Some(total), limit);
        self.categories.clear();
        let Some(input) = count("inputTokens", "input_tokens") else {
            return;
        };
        let Some(output) = count("outputTokens", "output_tokens") else {
            return;
        };
        let cached = count("cachedInputTokens", "cached_input_tokens").unwrap_or_default();
        let reasoning =
            count("reasoningOutputTokens", "reasoning_output_tokens").unwrap_or_default();
        // Both cache hits and reasoning are subsets, never additional usage.
        if input.checked_add(output) != Some(total) || cached > input || reasoning > output {
            return;
        }
        self.categories = vec![
            ("Cached input".into(), cached),
            ("New input".into(), input - cached),
            ("Output".into(), output - reasoning),
            ("Reasoning".into(), reasoning),
        ];
    }

    pub(super) fn cursor(&mut self, details: &pb::ConversationTokenDetails) {
        self.measure(
            Some(details.used_tokens.into()),
            Some(details.max_tokens.into()),
        );
        self.categories = details
            .breakdown
            .iter()
            .flat_map(|b| &b.categories)
            .map(|c| (c.label.clone(), u64::from(c.estimated_tokens)))
            .collect();
    }

    pub(in crate::remote) fn claude(&mut self, event: &Value) {
        match event["type"].as_str() {
            Some("system") if event["subtype"] == "init" => {
                self.mcp = event["tools"].as_array().map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .filter(|s| s.starts_with("mcp__"))
                        .map(str::to_owned)
                        .collect()
                });
                self.skills = event["skills"].as_array().map(|items| {
                    items
                        .iter()
                        .filter_map(Value::as_str)
                        .map(str::to_owned)
                        .collect()
                });
            }
            Some("assistant") => {
                let usage = &event["message"]["usage"];
                if usage["input_tokens"].is_u64() {
                    self.categories = [
                        ("Cached input", "cache_read_input_tokens"),
                        ("New input", "input_tokens"),
                        ("Cache write", "cache_creation_input_tokens"),
                        ("Output", "output_tokens"),
                    ]
                    .into_iter()
                    .filter_map(|(label, key)| Some((label.to_owned(), usage[key].as_u64()?)))
                    .collect();
                    self.used = Some(
                        self.categories
                            .iter()
                            .map(|(_, n)| *n)
                            .fold(0u64, u64::saturating_add),
                    );
                }
            }
            Some("result") => {
                if let Some(models) = event["modelUsage"].as_object().filter(|m| m.len() == 1) {
                    self.limit = models
                        .values()
                        .next()
                        .and_then(|v| v["contextWindow"].as_u64());
                }
            }
            _ => {}
        }
    }
}
