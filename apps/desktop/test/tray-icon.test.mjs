//! Checks the macOS menu bar footprint of the QueryOne mark.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

test("the Q occupies a square Retina menu bar slot with transparency", () => {
  const icon = readFileSync(new URL("../src-tauri/icons/tray-template.png", import.meta.url));
  assert.equal(icon.readUInt32BE(16), icon.readUInt32BE(20));
  assert.equal(icon.readUInt32BE(20), 36);
  assert.equal(icon[25], 6);
});
