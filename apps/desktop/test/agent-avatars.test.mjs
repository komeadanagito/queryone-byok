//! Verifies the QueryOne sidebar renders the shared pixel agent characters.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("the QueryOne sidebar uses pixel agents while task rows keep provider logos", () => {
  const page = readFileSync(
    new URL("../src/features/tray/TrayDashboard.tsx", import.meta.url),
    "utf8",
  );
  assert.match(page, /from "\.\.\/\.\.\/\.\.\/\.\.\/agent-avatars"/);
  assert.match(page, /function TaskPet\(/);
  assert.match(page, /<TaskPet agent=\{item\.id\}/);
  assert.match(page, /<TaskPet agent=\{agent\.id\}/);
  for (const key of [
    "cursor.svg",
    "openCodeIcon",
    "claudeIcon",
    "openAiIcon",
    "antigravity.svg",
  ]) {
    assert.ok(page.includes(key), "TrayDashboard.tsx missing " + key);
  }
});
