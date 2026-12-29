//! Checks the production assets embedded by both native shells after build:web.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

test("mobile chat ships without the desktop terminal engine and styles", () => {
  const assets = new URL("../../remote-web/dist-mobile/assets/", import.meta.url);
  const files = readdirSync(assets).filter(name => /\.(js|css)$/.test(name));
  assert.ok(files.some(name => name.endsWith(".js")));
  for (const name of files) {
    const code = readFileSync(new URL(name, assets), "utf8");
    assert.equal(code.includes("xterm-screen"), false, name);
  }
});
