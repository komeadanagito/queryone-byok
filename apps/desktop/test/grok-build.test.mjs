//! Keeps the takeover page and navigation consistent with the installed application.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("navigation, page title and installed version identify Grok Build", async () => {
  const read = path => readFile(new URL("../src/" + path, import.meta.url), "utf8");
  assert.match(await read("shell/AppLayout.tsx"), /path: "\/harness\/cursor", label: "Grok Build"/);
  const page = await read("features/models/CursorSettingsPage.tsx");
  assert.match(page, /title="Grok Build"/);
  assert.match(page, /CliStatusBar .*label="Grok Build"/);
});
