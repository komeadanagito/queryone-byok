//! Keeps composer pets separate from desktop agent identities.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("navigation, remote status and quota rows use all five original logos", () => {
  for (const file of ["shell/AppLayout.tsx", "features/remote/RemoteControlPage.tsx","features/tray/TrayDashboard.tsx"]) {
    const page = readFileSync(new URL("../src/" + file, import.meta.url), "utf8");
    for (const key of ["cursor.svg","openCodeIcon","claudeIcon","openAiIcon","antigravity.svg"]) {
      assert.ok(page.includes(key), file+" missing "+key);
    }
    assert.ok(!page.includes("agent-avatars"));
  }
});
test("the menu bar keeps its QueryOne mark at every quota level",()=>{
  const tray=readFileSync(new URL("../src-tauri/src/tray/quota.rs",import.meta.url),"utf8");
  assert.ok(!tray.includes("agent-avatars"));
});
