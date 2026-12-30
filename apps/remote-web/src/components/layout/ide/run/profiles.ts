//! Derives runnable targets from the active source file, package scripts and project manifests.
import { relativePath } from "../changes";
import { rangeAt } from "../project/positions";

export type ProjectInfo = {
  cwd?: string;
  manifests: string[];
  cargoBins?: string[];
  tsx?: string;
  dependencies?: { tool: "python" | "cargo" | "go"; name: string; version: string; development: boolean }[];
  package?: {
    packageManager?: string;
    scripts?: Record<string, string> | null;
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  } | null;
  binary: string;
};
export type Program = { program: string; args: string[]; cwd?: string };
export type Adapter = "python" | "node" | "lldb" | "go";
export type Profile = Program & {
  name: string;
  kind: "run" | "test" | "install" | "build";
  build?: Program;
  adapter?: Adapter;
  script?: string;
  custom?: boolean;
};

function manager(info: ProjectInfo) {
  const name = info.package?.packageManager;
  const selected = typeof name === "string" ? name.split("@")[0] : "";
  if (["pnpm", "npm", "yarn", "bun"].includes(selected)) return selected;
  if (info.manifests.includes("pnpm-lock.yaml")) return "pnpm";
  if (info.manifests.includes("yarn.lock")) return "yarn";
  if (info.manifests.some((file) => file.startsWith("bun.lock"))) return "bun";
  return "npm";
}

export function profiles(info: ProjectInfo, source: string, zh: boolean): Profile[] {
  const items: Profile[] = [];
  const cwd = info.cwd || undefined;
  const path = cwd && source.startsWith(cwd + "/") ? source.slice(cwd.length + 1) : source;
  const has = (file: string) => info.manifests.includes(file);
  const current = path.split("/").at(-1) ?? path;
  const add = (kind: Profile["kind"], program: string, args: string[], extra: Partial<Profile> = {}) => {
    items.push({ kind, program, args, name: [program, ...args].join(" "), cwd, ...extra });
  };
  const file = { name: current, script: path };
  const py = /\.pyw?$/i.test(path);
  const js = /\.[mc]?[jt]sx?$/i.test(path);
  const rs = path.endsWith(".rs");
  const go = path.endsWith(".go");
  if (py) add("run", "python", [path], { ...file, adapter: "python" });
  if (js) {
    const loader = info.tsx ?? (info.package?.devDependencies?.tsx ? "tsx" : undefined);
    const args = loader && /\.(?:[mc]?tsx?|jsx)$/i.test(path) ? ["--import", loader, path] : [path];
    add("run", "node", args, { ...file, adapter: "node" });
  }
  if (rs && !has("Cargo.toml"))
    add("run", info.binary, [], {
      ...file,
      adapter: "lldb",
      build: { program: "rustc", args: ["-g", path, "-o", info.binary] },
    });
  if (go) {
    const target = has("go.mod")
      ? path.includes("/")
        ? "./" + path.slice(0, path.lastIndexOf("/"))
        : "."
      : path;
    add("run", "go", ["run", target], { name: current, script: target, adapter: "go" });
  }
  if (/\.(cpp|cxx|cc|c)$/i.test(path)) {
    const program = path.endsWith(".c") ? "clang" : "clang++";
    add("run", info.binary, [], {
      ...file,
      adapter: "lldb",
      build: { program, args: ["-g", "-O0", path, "-o", info.binary] },
    });
  }
  if (has("Cargo.toml")) {
    if (info.cargoBins && info.cargoBins.length > 1) {
      const target = path.match(/^src\/bin\/([^/]+)(?:\.rs|\/main\.rs)$/)?.[1];
      const names = [...info.cargoBins].sort((a, b) => Number(b === target) - Number(a === target));
      for (const name of names) add("run", "cargo", ["run", "--bin", name], { adapter: "lldb" });
    } else add("run", "cargo", ["run"], { adapter: "lldb" });
    add("test", "cargo", ["test"]);
    add("build", "cargo", ["check"]);
    add("install", "cargo", ["fetch"]);
  }
  if (has("go.mod")) {
    if (!go) add("run", "go", ["run", "."], { adapter: "go", script: "." });
    add("test", "go", ["test", "./..."]);
    add("install", "go", ["mod", "download"]);
  }
  if (has("package.json")) {
    const tool = manager(info);
    const scripts = info.package?.scripts;
    if (scripts && typeof scripts === "object") {
      for (const name of Object.keys(scripts)) {
        if (!name || name.startsWith("-") || typeof scripts[name] !== "string") continue;
        add(/^test($|:)/.test(name) ? "test" : /^build($|:)/.test(name) ? "build" : "run", tool, [
          "run",
          name,
        ]);
      }
    }
    add("install", tool, ["install"]);
  }
  if ((js || has("package.json")) && !items.some((i) => i.kind === "test" && i.program === manager(info)))
    add("test", "node", ["--test"]);
  if (py || has("pyproject.toml") || has("pytest.ini") || has("requirements.txt") || has("setup.py")) {
    add("test", "python", ["-m", "pytest", "-q"], {
      name: zh ? "Python 测试 · pytest" : "Python tests · pytest",
    });
    if (has("uv.lock")) add("install", "uv", ["sync"]);
    else if (has("requirements.txt"))
      add("install", "python", ["-m", "pip", "install", "-r", "requirements.txt"]);
    else if (has("pyproject.toml") || has("setup.py"))
      add("install", "python", ["-m", "pip", "install", "-e", "."]);
  }
  if (has("CMakeLists.txt")) {
    add("build", "cmake", ["--build", "build"], {
      build: { program: "cmake", args: ["-S", ".", "-B", "build"] },
    });
    add("test", "ctest", ["--test-dir", "build", "--output-on-failure"]);
  }
  if ((py || js || go || rs) && items.length) {
    const preferred = py ? ["python"] : go ? ["go"] : rs ? ["cargo", "rustc"] : ["node", manager(info)];
    items.sort(
      (a, b) =>
        Number(!preferred.includes(a.program) && a.script !== path) -
        Number(!preferred.includes(b.program) && b.script !== path),
    );
  }
  for (const profile of items) if (profile.build) profile.build.cwd = cwd;
  return items;
}

export function instantiate(profile: Profile, root: string, path: string): Profile {
  const resolve = (token: string) =>
    token.replace(/\$(PROJECT_DIR|FILE)\$/g, (_, name) => (name === "PROJECT_DIR" ? root : path));
  return {
    ...profile,
    program: resolve(profile.program),
    args: profile.args.map(resolve),
    cwd: profile.cwd ? resolve(profile.cwd) : undefined,
    script: profile.script ? resolve(profile.script) : undefined,
  };
}

export function parseLocation(root: string, raw: string, cwd?: string) {
  const text = raw.replaceAll("\\", "/");
  const match =
    /File "([^"]+)", line (\d+)/.exec(text) ??
    /(?:^|\s|\()((?:[a-z]:\/|\.?\/)?[^()\n]*?\.[\w+-]+)(?:\(|:)(\d+)(?:[,:](\d+))?/i.exec(
      text.replace(/^\s*(?:at\s+(?:[^(]+?\s+\()?|-->\s+|╰─\s*)/, ""),
    );
  if (!match) return null;
  const file = match[1]
    .trim()
    .replace(/^file:\/\/\/(?=[a-z]:)/i, "")
    .replace(/^file:\/\//, "")
    .replace(/^\.\//, "");
  const path = /^(?:[a-z]:\/|\/)/i.test(file)
    ? relativePath(root, file)
    : cwd && cwd !== "."
      ? cwd + "/" + file
      : file;
  if (!path || path.split("/").some((part) => !part || part === ".." || part === "." || part.includes(":")))
    return null;
  return { path, range: rangeAt(Math.max(0, Number(match[2]) - 1), Math.max(0, Number(match[3] ?? 1) - 1)) };
}
