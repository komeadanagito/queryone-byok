//! Runs the desktop IDE against Vite and a compiled native host in disposable projects.
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { createServer } from "vite";

const root = resolve(import.meta.dirname, "../../..");
const require = createRequire(import.meta.url);
require.resolve("playwright");
if (!process.env.QUERYONE_IDE_HOME)
  throw new Error("Set QUERYONE_IDE_HOME to the IDE tools directory. See docs/ide.md.");
const build = execFileSync(
  "cargo",
  [
    "test",
    "--locked",
    "-p",
    "queryone-ide",
    "--test",
    "host",
    "--no-run",
    "--message-format=json-render-diagnostics",
  ],
  {
    cwd: root,
    stdio: ["ignore", "pipe", "inherit"],
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  },
);
const host = build
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line))
  .find((step) => step.target?.name === "host" && step.executable);
if (!host) throw new Error("Cargo did not emit the IDE test executable");
const server = await createServer({
  server: { host: "127.0.0.1", hmr: false, port: 52748 },
  logLevel: "error",
});
const suites = ["appearance", "workbench", "edit", "files", "language", "run", "debug", "agent"].map(
  (name) => "test/ide-" + name + ".mjs",
);
try {
  await server.listen();
  const engines = process.env.ENGINE ? [process.env.ENGINE] : ["chromium", "webkit"];
  for (const engine of engines) {
    console.log(engine);
    const child = spawn(
      process.execPath,
      ["--test", "--test-concurrency=1", ...process.argv.slice(2), ...suites],
      {
        stdio: "inherit",
        windowsHide: true,
        env: {
          ...process.env,
          ENGINE: engine,
          QUERYONE_IDE_HOST: host.executable,
          IDE_VITE_URL: server.resolvedUrls.local[0].replace(/\/$/, ""),
        },
      },
    );
    const [code] = await once(child, "exit");
    if (code !== 0) process.exitCode = 1;
  }
} finally {
  await server.close();
}
