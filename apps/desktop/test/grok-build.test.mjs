//! Keeps the takeover page and navigation consistent with the installed application.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("navigation, page title and installed version identify Grok Build", async () => {
  const read = path => readFile(new URL("../src/" + path, import.meta.url), "utf8");
  assert.match(await read("shell/AppLayout.tsx"), /path: "\/harness\/cursor", label: "Grok Build"/);
  const page = await read("features/models/CursorSettingsPage.tsx");
  assert.match(page, /title="Grok Build"/);
  assert.match(page, /CliStatusBar toolId="cursor" label="Grok Build \(Cursor\)"/);
  assert.match(page, /CliStatusBar toolId="grok" label="Grok Build \(CLI\)"/);
});

test("the Grok CLI and bundled plugin use the Grok mark while Cursor keeps its own icon", async () => {
  const root = new URL("../../../server/plugins/build-in/grok-auth/", import.meta.url);
  const manifest = JSON.parse(await readFile(new URL("plugin.json", root), "utf8"));
  const icon = await readFile(new URL(manifest.icon, root), "utf8");
  assert.match(icon, /M13\.374 20\.5407L24\.4555 12\.3506/);
  assert.notEqual(manifest.version, "0.1.7", "already-installed plugins must refresh their icon");
  const bar = await readFile(new URL("../src/features/agents/CliStatusBar.tsx", import.meta.url), "utf8");
  assert.match(bar, /grok-auth\/assets\/grok\.svg/);
  assert.match(bar, /case "grok":\s*return \{ (src|mask): grokIconUrl \}/);
  assert.match(bar, /case "cursor":\s*return \{ src: cursorIconUrl \}/);
});
