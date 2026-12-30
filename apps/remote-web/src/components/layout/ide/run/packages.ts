//! Maps a package name to explicit package manager arguments without invoking a shell.
const commands: Record<string, { add: string[]; remove: string[] }> = {
  npm: { add: ["install"], remove: ["uninstall"] },
  yarn: { add: ["add"], remove: ["remove"] },
  pnpm: { add: ["add"], remove: ["remove"] },
  bun: { add: ["add"], remove: ["remove"] },
  uv: { add: ["add"], remove: ["remove"] },
  cargo: { add: ["add"], remove: ["remove"] },
  python: { add: ["-m", "pip", "install"], remove: ["-m", "pip", "uninstall", "-y"] },
  go: { add: ["get"], remove: ["get"] },
};

export function packageArgs(tool: string, name: string, action: "add" | "remove", dev: boolean) {
  if (
    !Object.hasOwn(commands, tool) ||
    name.length > 256 ||
    !/^(?:@[\w.-]+\/)?[\w][\w./-]*(?:@[\w.+~*-]+|[=~!<>]+[\w.+*-]+)?$/.test(name) ||
    name.split("/").some((part) => !part || part === "." || part === "..")
  )
    return null;
  if (/[!<>=]/.test(name) && !["python", "uv"].includes(tool)) return null;
  const args = [...commands[tool][action], tool === "go" && action === "remove" ? name + "@none" : name];
  if (dev) {
    if (tool === "uv" || tool === "cargo") args.push("--dev");
    else if (action === "add" && tool !== "go" && tool !== "python") args.push("-D");
  }
  return args;
}
