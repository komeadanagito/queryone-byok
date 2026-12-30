//! Translates the chosen run configuration into an adapter launch and optional build.
import type { Profile, Program } from "../run/profiles";

export function absolute(root: string, path: string) {
  if (/^(?:[a-z]:[\\/]|[\\/])/i.test(path)) return path;
  const file = root.replace(/[\\/]+$/, "") + "/" + path.replace(/^\.\//, "");
  return /^[a-z]:/i.test(root) ? file.replaceAll("/", "\\") : file;
}

export function build(profile: Profile): Program | undefined {
  if (profile.program === "cargo" && profile.adapter === "lldb") {
    const end = profile.args.indexOf("--");
    const target = profile.args.slice(profile.args[0] === "run" ? 1 : 0, end === -1 ? undefined : end);
    return {
      program: "cargo",
      args: ["build", "--message-format=json-render-diagnostics", ...target],
      cwd: profile.cwd,
    };
  }
  return profile.build;
}

export function binary(output: string) {
  const files: string[] = [];
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith("{")) continue;
    try {
      const item = JSON.parse(line);
      if (item.reason === "compiler-artifact" && item.executable && item.target.kind.includes("bin"))
        files.push(item.executable);
    } catch {
      /* Compiler messages can be interleaved with Cargo JSON. */
    }
  }
  if (files.length !== 1)
    throw new Error("Expected one Cargo executable. Select a binary in the run configuration.");
  return files[0];
}

export function launchArguments(root: string, profile: Profile, built?: string) {
  const cwd = profile.cwd ? absolute(root, profile.cwd) : root;
  const script = profile.script || profile.args[0] || profile.program;
  const program = absolute(profile.custom ? root : cwd, script);
  const index = profile.args.indexOf(script);
  const args = index < 0 ? profile.args : profile.args.slice(index + 1);
  const common = { name: profile.name, request: "launch", cwd, program, args, stopOnEntry: false };
  switch (profile.adapter) {
    case "node":
      return {
        ...common,
        type: "pwa-node",
        runtimeExecutable: profile.program,
        runtimeArgs: index > 0 ? profile.args.slice(0, index) : [],
        console: "internalConsole",
        outputCapture: "std",
        sourceMaps: true,
        skipFiles: ["<node_internals>/**"],
        __workspaceFolder: root,
      };
    case "python":
      return {
        ...common,
        type: "python",
        console: "internalConsole",
        justMyCode: true,
        redirectOutput: true,
        subProcess: false,
        ...(profile.program !== "python" ? { python: profile.program } : {}),
      };
    case "go":
      return { ...common, type: "go", mode: "debug", args: profile.custom ? args : [] };
    case "lldb": {
      const delimiter = profile.args.indexOf("--");
      const argv = built ? (delimiter === -1 ? [] : profile.args.slice(delimiter + 1)) : profile.args;
      return {
        ...common,
        type: "lldb",
        program: built || absolute(root, profile.build ? profile.program : profile.script || profile.program),
        args: argv,
      };
    }
    default:
      throw new Error("No debugger selected");
  }
}
