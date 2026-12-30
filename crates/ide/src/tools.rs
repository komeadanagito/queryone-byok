//! Resolves known language servers and explicit per-project tool overrides.
use crate::{process, Project};
use serde::Deserialize;
use std::{path::Path, time::Duration};
use tokio::{io::AsyncWriteExt, process::Command, time::timeout};

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tool {
    Typescript,
    Python,
    Rust,
    Go,
    Cpp,
}

pub fn service(
    home: &Path,
    tool: Tool,
    program: Option<String>,
    args: Option<Vec<String>>,
) -> Command {
    let (executable, script, defaults): (&str, Option<&str>, &[&str]) = match tool {
        Tool::Typescript => (
            "typescript-language-server",
            Some("typescript-language-server/lib/cli.mjs"),
            &["--stdio"],
        ),
        Tool::Python => (
            "pyright-langserver",
            Some("pyright/langserver.index.js"),
            &["--stdio"],
        ),
        Tool::Rust => ("rust-analyzer", None, &[]),
        Tool::Go => ("gopls", None, &["serve"]),
        Tool::Cpp => (
            "clangd",
            None,
            &[
                "--background-index",
                "--clang-tidy",
                "--header-insertion=never",
            ],
        ),
    };
    let script = script
        .map(|file| home.join("node_modules").join(file))
        .filter(|path| path.is_file());
    let mut command = if let Some(custom) = program.filter(|p| !p.trim().is_empty()) {
        Command::new(custom)
    } else if let Some(entry) = script {
        let mut node = Command::new("node");
        node.arg(entry);
        node
    } else if matches!(tool, Tool::Go) && home.join("go").join(bin("gopls")).is_file() {
        Command::new(home.join("go").join(bin("gopls")))
    } else if matches!(tool, Tool::Cpp) {
        crate::runtime::llvm("clangd")
    } else {
        Command::new(executable)
    };
    match args {
        Some(values) => command.args(values),
        None => command.args(defaults),
    };
    command
}

pub fn bin(name: &str) -> String {
    format!("{}{}", name, std::env::consts::EXE_SUFFIX)
}
pub fn command_name(name: &str) -> String {
    if cfg!(windows) && matches!(name, "npm" | "pnpm" | "yarn" | "npx" | "corepack") {
        format!("{name}.cmd")
    } else {
        name.to_owned()
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Package {
    Node,
    Python,
    Rust,
    Go,
    JsDebug,
    Delve,
}

pub fn install(home: &Path, package: Package) -> Result<Command, String> {
    std::fs::create_dir_all(home).map_err(|e| format!("Create IDE tool directory: {e}"))?;
    let mut command = match package {
        Package::Node => {
            let mut cmd = Command::new(command_name("npm"));
            cmd.args(["install", "--prefix"]).arg(home).args([
                "--no-fund",
                "--no-audit",
                "--ignore-scripts",
                "--save-exact",
                "typescript-language-server@5.3.0",
                "typescript@5.9.3",
                "tsx@4.23.18",
                "pyright@1.1.414",
                "prettier@3.10.3",
            ]);
            cmd
        }
        Package::Python => {
            let mut cmd = if let Some(uv) = crate::runtime::path_program("uv") {
                Command::new(uv)
            } else {
                let mut python = Command::new(if cfg!(windows) { "python" } else { "python3" });
                python.arg("-m");
                python
            };
            cmd.args(["pip", "install", "--upgrade", "--target"])
                .arg(home.join("python"))
                .args([
                    "--only-binary=:all:",
                    "debugpy==1.8.23",
                    "ruff==0.17.8",
                    "pytest==9.2.0",
                ]);
            cmd
        }
        Package::Rust => {
            let mut cmd = Command::new("rustup");
            cmd.args(["component", "add", "rust-analyzer", "rustfmt"]);
            cmd
        }
        Package::JsDebug => unreachable!("JS Debug uses a verified release archive"),
        Package::Go | Package::Delve => {
            let mut cmd = Command::new("go");
            let target = if matches!(package, Package::Go) {
                "golang.org/x/tools/gopls@v0.25.0"
            } else {
                "github.com/go-delve/delve/cmd/dlv@v1.28.0"
            };
            cmd.env("GOBIN", home.join("go")).args(["install", target]);
            cmd
        }
    };
    command.current_dir(home);
    Ok(command)
}

pub async fn format(
    home: &Path,
    project: &Project,
    path: &str,
    text: String,
) -> Result<String, String> {
    let full = project.resolve(path)?;
    if !full.is_file() || text.len() > crate::files::MAX_TEXT_BYTES {
        return Err(format!("Format requires a text file up to 4 MiB: {path}"));
    }
    let mut command = match full
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase()
        .as_str()
    {
        "py" | "pyi" | "pyw" => {
            let prefix = home.join("python");
            let exe = ["bin", "Scripts"]
                .iter()
                .map(|dir| prefix.join(dir).join(bin("ruff")))
                .find(|p| p.is_file());
            let mut ruff = Command::new(exe.unwrap_or_else(|| "ruff".into()));
            ruff.args(["format", "--stdin-filename"]).arg(full).arg("-");
            ruff
        }
        "json" | "jsonc" | "yaml" | "yml" | "md" | "markdown" | "css" | "scss" | "html" | "js"
        | "ts" | "tsx" | "jsx" | "vue" | "mjs" | "cjs" => {
            let mut node = Command::new("node");
            node.arg(home.join("node_modules/prettier/bin/prettier.cjs"))
                .arg("--stdin-filepath")
                .arg(full);
            node
        }
        _ => return Err(format!("No formatter for {path}")),
    };
    command.current_dir(project.root());
    let mut child = process::spawn(command)?;
    let mut input = child.stdin().take().expect("piped stdin");
    let task = async {
        let (write, output) = tokio::join!(
            async move { input.write_all(text.as_bytes()).await },
            Box::into_pin(child.wait_with_output())
        );
        let output = output.map_err(|e| format!("Format {path}: {e}"))?;
        if !output.status.success() {
            return Err(String::from_utf8_lossy(&output.stderr)
                .chars()
                .take(1500)
                .collect());
        }
        write.map_err(|e| format!("Format {path}: {e}"))?;
        String::from_utf8(output.stdout).map_err(|e| format!("Formatter output is not UTF-8: {e}"))
    };
    timeout(Duration::from_secs(20), task)
        .await
        .map_err(|_| format!("Format {path}: exceeded 20 seconds"))?
}
