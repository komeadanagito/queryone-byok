//! Discovers project manifests and launches language runtimes without an intermediate shell.
use crate::{
    tools::{bin, command_name},
    Project,
};
use serde_json::{json, Value};
use std::{
    collections::hash_map::DefaultHasher,
    env,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
};
use tokio::process::Command;

const MANIFESTS: &[&str] = &[
    "package.json",
    "pyproject.toml",
    "requirements.txt",
    "setup.py",
    "uv.lock",
    "pytest.ini",
    "Cargo.toml",
    "go.mod",
    "CMakeLists.txt",
];

const LOCKFILES: &[&str] = &[
    "pnpm-lock.yaml",
    "yarn.lock",
    "package-lock.json",
    "bun.lock",
    "bun.lockb",
];

pub fn is_manifest(path: &str) -> bool {
    let name = path.rsplit('/').next().unwrap_or_default();
    MANIFESTS.contains(&name) || LOCKFILES.contains(&name)
}

pub fn inspect(workspace: &Project, directory: Option<&str>, home: &Path) -> Result<Value, String> {
    let folder = workspace.directory(directory)?;
    let mut project = folder;
    let mut manifests = loop {
        let names: Vec<_> = MANIFESTS
            .iter()
            .filter(|name| project.root().join(name).is_file())
            .copied()
            .collect();
        if !names.is_empty() || project.root() == workspace.root() {
            break names;
        }
        project.root.pop();
    };
    if manifests.contains(&"package.json") {
        // Monorepos often keep their package manager's lockfile at the workspace boundary.
        for dir in project
            .root()
            .ancestors()
            .take_while(|dir| dir.starts_with(workspace.root()))
        {
            if let Some(name) = LOCKFILES.iter().find(|name| dir.join(name).is_file()) {
                manifests.push(*name);
                break;
            }
        }
    }
    let cwd = project
        .root()
        .strip_prefix(workspace.root())
        .map_err(|e| e.to_string())?
        .to_string_lossy()
        .replace('\\', "/");
    let package = project
        .read("package.json")
        .ok()
        .and_then(|body| serde_json::from_str::<Value>(&body).ok())
        .map(|pkg| {
            json!({
                "scripts":pkg["scripts"].as_object(),
                "packageManager":pkg["packageManager"].as_str(),
                "dependencies":pkg["dependencies"].as_object(),
                "devDependencies":pkg["devDependencies"].as_object()
            })
        });
    let mut id = DefaultHasher::new();
    project.root().hash(&mut id);
    let build = home.join("build");
    std::fs::create_dir_all(&build).map_err(|e| format!("Create IDE build directory: {e}"))?;
    let output = build.join(bin(&format!("project-{:x}", id.finish())));
    let mut info = json!(crate::manifest::read(&project));
    if project
        .root()
        .ancestors()
        .take_while(|dir| dir.starts_with(workspace.root()))
        .any(|dir| dir.join("node_modules/tsx/package.json").is_file())
    {
        info["tsx"] = json!("tsx");
    } else {
        let loader = home.join("node_modules/tsx/dist/loader.mjs");
        if loader.is_file() {
            if let Ok(url) = url::Url::from_file_path(loader) {
                info["tsx"] = json!(url.as_str());
            }
        }
    }
    info["cwd"] = json!(cwd);
    info["manifests"] = json!(manifests);
    info["package"] = json!(package);
    info["binary"] = json!(output);
    Ok(info)
}

pub fn path_program(name: &str) -> Option<PathBuf> {
    env::split_paths(&env::var_os("PATH")?)
        .filter(|dir| dir.is_absolute())
        .filter(|dir| !cfg!(windows) || !dir.ends_with("WindowsApps"))
        .map(|dir| dir.join(bin(name)))
        .find(|file| file.is_file())
}

pub fn python(project: &Project) -> Command {
    for local in [".venv", "venv"] {
        let exe = project.root().join(local).join(if cfg!(windows) {
            "Scripts/python.exe"
        } else {
            "bin/python"
        });
        if exe.is_file() {
            return Command::new(exe);
        }
    }
    for name in if cfg!(windows) {
        ["python", "python3", "py"]
    } else {
        ["python3", "python", "py"]
    } {
        if let Some(path) = path_program(name) {
            return Command::new(path);
        }
    }
    if let Some(path) = path_program("uv") {
        let mut cmd = Command::new(path);
        cmd.args(["run", "--offline", "--no-project", "--", "python"]);
        return cmd;
    }
    Command::new(if cfg!(windows) { "py" } else { "python3" })
}

pub fn python_tools(cmd: &mut Command, home: &Path) {
    let dir = home.join("python");
    if !dir.is_dir() {
        return;
    }
    let mut paths: Vec<_> = env::var_os("PYTHONPATH")
        .map(|p| env::split_paths(&p).collect())
        .unwrap_or_default();
    paths.push(dir);
    if let Ok(value) = env::join_paths(paths) {
        cmd.env("PYTHONPATH", value);
    }
}

pub fn llvm(name: &str) -> Command {
    let file = Path::new(r"C:\Program Files\LLVM\bin").join(bin(name));
    let mut cmd = if cfg!(windows) && file.is_file() {
        Command::new(file)
    } else {
        Command::new(name)
    };
    #[cfg(windows)]
    if name != "lldb-dap" {
        if let Some(msvc) = find_msvc_tools::find_tool(env::consts::ARCH, "cl.exe") {
            for (key, value) in msvc.env() {
                cmd.env(key, value);
            }
        }
    }
    if cfg!(windows) && name == "lldb-dap" {
        // LLVM on Windows dynamically links the Python DLL, even for C++ targets.
        let mut paths: Vec<_> =
            env::split_paths(&env::var_os("PATH").unwrap_or_default()).collect();
        let uv = env::var_os("UV_PYTHON_INSTALL_DIR")
            .map(PathBuf::from)
            .or_else(|| env::var_os("APPDATA").map(|base| Path::new(&base).join("uv/python")));
        let local =
            env::var_os("LOCALAPPDATA").map(|base| Path::new(&base).join("Programs/Python"));
        for directory in [uv, local].into_iter().flatten() {
            if let Ok(versions) = std::fs::read_dir(directory) {
                paths.extend(
                    versions
                        .flatten()
                        .map(|v| v.path())
                        .filter(|p| p.join("python.exe").is_file()),
                );
            }
        }
        if let Ok(value) = env::join_paths(paths) {
            cmd.env("PATH", value);
        }
    }
    cmd
}

pub fn task(project: &Project, home: &Path, program: &str, args: &[String]) -> Command {
    match program {
        "python" => {
            let mut cmd = python(project);
            cmd.env("PYTHONUNBUFFERED", "1").env("PYTHONUTF8", "1");
            if args.first().is_some_and(|s| s == "-m") && args.get(1).is_some_and(|s| s == "pytest")
            {
                python_tools(&mut cmd, home);
            }
            cmd
        }
        "clang" | "clang++" => llvm(program),
        _ => Command::new(command_name(program)),
    }
}
