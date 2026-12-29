//! Verifies that rebuilding the Agent UI cannot leave the desktop without a workspace.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "vite";
import { expect, test } from "vitest";

test("a failed build keeps the last working Agent page until the next build succeeds", async ({ onTestFinished }) => {
  const root = mkdtempSync(join(tmpdir(), "queryone-agent-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const outDir = join(root, "app");
  const config = {
    root,
    configFile: join(import.meta.dirname, "../vite.config.ts"),
    logLevel: "silent" as const,
    build: { outDir },
  };
  writeFileSync(join(root, "index.html"), '<html>\r\n<head></head>\r\n<body>\r\n<script type="module" src="./main.js"></script>\r\n</body></html>');
  writeFileSync(join(root, "main.js"), 'document.title = "first"');
  await build(config);
  const entry = () => readFileSync(join(outDir, "index.html"), "utf8");
  const assets = () => readdirSync(join(outDir, "assets"));
  const first = entry();
  expect(first, "the bundled entry stays LF text on Windows").not.toContain("\r");
  const scripts = assets();

  writeFileSync(join(root, "main.js"), 'document.title = "second"');
  await expect(build({
    ...config,
    plugins: [{ name: "interrupt", renderChunk() { throw new Error("render interrupted"); } }],
  })).rejects.toThrow("render interrupted");
  expect(entry()).toBe(first);
  expect(assets()).toEqual(scripts);

  await build(config);
  expect(entry()).not.toBe(first);
  expect(assets()).toHaveLength(1);
  expect(entry()).toContain(assets()[0]);
});
