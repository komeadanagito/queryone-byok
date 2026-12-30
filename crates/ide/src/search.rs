//! Searches visible project text and unsaved buffers using the editor's UTF-16 coordinates.
use crate::files::{generated, read_text, Project, MAX_TEXT_BYTES};
use ignore::WalkBuilder;
use regex::RegexBuilder;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Search {
    pub query: String,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub regex: bool,
    pub replacement: Option<String>,
    pub buffers: BTreeMap<String, String>,
}

#[derive(Debug, Default, Serialize)]
pub struct SearchResults {
    pub hits: Vec<Hit>,
    pub truncated: bool,
}

#[derive(Debug, Serialize)]
pub struct Hit {
    pub path: String,
    pub line: usize,
    pub column: usize,
    pub end: usize,
    pub text: String,
    pub replacement: Option<String>,
}

impl Project {
    pub fn search(&self, query: Search) -> Result<SearchResults, String> {
        self.search_while(query, || true)
    }

    pub fn search_while(
        &self,
        query: Search,
        active: impl Fn() -> bool,
    ) -> Result<SearchResults, String> {
        if query.query.is_empty() || query.query.len() > 4096 {
            return Err("Search requires 1 to 4096 bytes".into());
        }
        for (path, text) in &query.buffers {
            self.resolve(path)?;
            if text.len() > MAX_TEXT_BYTES {
                return Err(format!("Unsaved file exceeds 4 MiB: {path}"));
            }
        }
        let mut pattern = if query.regex {
            query.query
        } else {
            regex::escape(&query.query)
        };
        if query.whole_word {
            pattern = format!(r"\b(?:{pattern})\b");
        }
        let regex = RegexBuilder::new(&pattern)
            .case_insensitive(!query.case_sensitive)
            .size_limit(4 * 1024 * 1024)
            .build()
            .map_err(|e| e.to_string())?;
        let mut results = SearchResults::default();
        let mut budget = MAX_TEXT_BYTES;
        let walker = WalkBuilder::new(&self.root)
            .require_git(false)
            .hidden(false)
            .follow_links(false)
            .sort_by_file_name(|a, b| a.cmp(b))
            .filter_entry(|entry| {
                entry.depth() == 0 || !generated(&entry.file_name().to_string_lossy())
            })
            .build();
        for entry in walker.flatten() {
            if !active() {
                return Err("Project search cancelled".into());
            }
            if !entry.file_type().is_some_and(|kind| kind.is_file()) {
                continue;
            }
            let Ok(relative) = entry.path().strip_prefix(&self.root) else {
                continue;
            };
            let Some(relative) = relative.to_str() else {
                continue;
            };
            let path = relative.replace('\\', "/");
            let disk;
            let text = if let Some(buffer) = query.buffers.get(&path) {
                buffer
            } else {
                let Ok(body) = read_text(entry.path()) else {
                    continue;
                };
                disk = body;
                &disk
            };
            for (line, text) in text.lines().enumerate() {
                if line % 512 == 0 && !active() {
                    return Err("Project search cancelled".into());
                }
                for captures in regex.captures_iter(text) {
                    let matched = captures.get(0).expect("regex match");
                    let replacement = query.replacement.as_ref().map(|template| {
                        if !query.regex {
                            return template.clone();
                        }
                        let mut value = String::new();
                        captures.expand(template, &mut value);
                        value
                    });
                    let bytes =
                        path.len() + text.len() + replacement.as_ref().map_or(0, String::len);
                    if results.hits.len() >= 2000 || bytes > budget {
                        results.truncated = true;
                        return Ok(results);
                    }
                    budget -= bytes;
                    let column = text[..matched.start()].encode_utf16().count();
                    results.hits.push(Hit {
                        path: path.clone(),
                        line,
                        column,
                        end: column + matched.as_str().encode_utf16().count(),
                        text: text.into(),
                        replacement,
                    });
                }
            }
        }
        Ok(results)
    }
}
