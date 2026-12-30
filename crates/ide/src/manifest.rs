//! Reads runnable Cargo targets and direct dependencies without executing project code.
use crate::Project;
use regex::Regex;
use serde::Serialize;
use serde_json::Value;
use std::{collections::BTreeSet, fs, sync::LazyLock};

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Metadata {
    cargo_bins: BTreeSet<String>,
    dependencies: Vec<Dependency>,
}

#[derive(Serialize)]
struct Dependency {
    tool: &'static str,
    name: String,
    version: String,
    development: bool,
}

fn toml_file(project: &Project, path: &str) -> Option<Value> {
    toml::from_str(&project.read(path).ok()?).ok()
}

pub fn read(project: &Project) -> Metadata {
    let mut meta = Metadata::default();
    if let Some(cargo) = toml_file(project, "Cargo.toml") {
        meta.cargo(project, &cargo);
    }
    if let Some(python) = toml_file(project, "pyproject.toml") {
        for (declarations, dev) in [
            (&python["project"]["dependencies"], false),
            (&python["dependency-groups"]["dev"], true),
        ] {
            for row in declarations
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
            {
                meta.python(row, dev);
            }
        }
    }
    if let Ok(requirements) = project.read("requirements.txt") {
        for row in requirements.lines() {
            meta.python(row, false);
        }
    }
    if let Ok(module) = project.read("go.mod") {
        meta.go(&module);
    }
    meta
}

impl Metadata {
    fn push(&mut self, tool: &'static str, name: &str, version: &str, development: bool) {
        if self.dependencies.len() < 5000 && name.len() <= 256 && version.len() <= 256 {
            self.dependencies.push(Dependency {
                tool,
                name: name.into(),
                version: version.into(),
                development,
            });
        }
    }

    fn cargo(&mut self, project: &Project, cargo: &Value) {
        for entry in cargo["bin"].as_array().into_iter().flatten() {
            if let Some(name) = entry["name"].as_str() {
                self.cargo_bins.insert(name.into());
            }
        }
        if cargo["package"]["autobins"] != false {
            if let Some(name) = cargo["package"]["name"].as_str() {
                if project.resolve("src/main.rs").is_ok() {
                    self.cargo_bins.insert(name.into());
                }
                if let Ok(folder) = project.directory(Some("src/bin")) {
                    for item in fs::read_dir(folder.root()).into_iter().flatten().flatten() {
                        let file = item.file_name();
                        let Some(file) = file.to_str() else { continue };
                        if let Some(bin) = file.strip_suffix(".rs") {
                            if folder.resolve(file).is_ok() {
                                self.cargo_bins.insert(bin.into());
                            }
                        } else if folder.resolve(&format!("{file}/main.rs")).is_ok() {
                            self.cargo_bins.insert(file.into());
                        }
                    }
                }
            }
        }
        for (section, dev) in [("dependencies", false), ("dev-dependencies", true)] {
            for (name, spec) in cargo[section].as_object().into_iter().flatten() {
                let version = spec
                    .as_str()
                    .or_else(|| spec["version"].as_str())
                    .or_else(|| {
                        ["workspace", "git", "path"]
                            .into_iter()
                            .find(|key| spec.get(key).is_some())
                    })
                    .unwrap_or("");
                self.push("cargo", name, version, dev);
            }
        }
    }

    fn python(&mut self, row: &str, dev: bool) {
        // Only expose the distribution and version, never index URLs or direct references.
        static REQUIREMENT: LazyLock<Regex> = LazyLock::new(|| {
            Regex::new(
            r"^\s*([a-zA-Z0-9][a-zA-Z0-9_.-]*)(?:\[[^\]]+\])?\s*([=~!<>][a-zA-Z0-9_.+*,=~!<> -]*)?\s*(?:$|[;#@])"
        ).unwrap()
        });
        if let Some(m) = REQUIREMENT.captures(row) {
            self.push(
                "python",
                &m[1],
                m.get(2).map_or("", |v| v.as_str().trim()),
                dev,
            );
        }
    }

    fn go(&mut self, module: &str) {
        let mut block = false;
        for row in module.lines().map(str::trim) {
            let mut words = row.split_whitespace();
            let Some(first) = words.next() else { continue };
            let name = match first {
                "require" => match words.next() {
                    Some("(") => {
                        block = true;
                        continue;
                    }
                    Some(name) => name,
                    None => continue,
                },
                ")" => {
                    block = false;
                    continue;
                }
                word if block && !word.starts_with("//") => word,
                _ => continue,
            };
            if let Some(version) = words.next().filter(|v| v.starts_with('v')) {
                if !words.any(|w| w == "indirect") {
                    self.push("go", name, version, false);
                }
            }
        }
    }
}
