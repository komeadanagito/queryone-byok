//! Only the main window may persist edits made in the embedded project IDE.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
const read = name => readFileSync(new URL("../src-tauri/"+name,import.meta.url),"utf8");
test("project saves reach the native command only from the main window",()=>{
  assert.ok(read("build.rs").includes('"workspace_save"'));
  const main=JSON.parse(read("capabilities/default.json"));
  assert.deepEqual(main.webviews,["main"]);
  assert.ok(main.permissions.includes("allow-workspace-save"));
  assert.ok(!JSON.parse(read("capabilities/dashboard.json")).permissions.includes("allow-workspace-save"));
});
