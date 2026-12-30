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

test("creating a project file or folder is limited to the main editor window", () => {
  assert.ok(read("build.rs").includes('"workspace_create"'));
  const main = JSON.parse(read("capabilities/default.json"));
  assert.deepEqual(main.webviews, ["main"]);
  assert.ok(main.permissions.includes("allow-workspace-create"));
  assert.ok(!JSON.parse(read("capabilities/dashboard.json")).permissions.includes("allow-workspace-create"));
});

test("renaming and recycling project entries are restricted to the main desktop window", () => {
  const main = JSON.parse(read("capabilities/default.json"));
  const dashboard = JSON.parse(read("capabilities/dashboard.json"));
  assert.deepEqual(main.webviews, ["main"]);
  for (const action of ["rename", "delete"]) {
    assert.ok(read("build.rs").includes('"workspace_' + action + '"'), action);
    assert.ok(main.permissions.includes("allow-workspace-" + action), action);
    assert.ok(!dashboard.permissions.includes("allow-workspace-" + action), action);
  }
});

test("only the main desktop window can start GitHub browser authorization", () => {
  const main = JSON.parse(read("capabilities/default.json"));
  assert.deepEqual(main.webviews, ["main"]);
  assert.ok(main.permissions.includes("allow-workspace-github-login"));
  assert.ok(!JSON.parse(read("capabilities/dashboard.json")).permissions.includes("allow-workspace-github-login"));
});

test("local IDE jobs are available only to the main desktop webview", () => {
  assert.ok(read("build.rs").includes('"workspace_ide"'));
  const main = JSON.parse(read("capabilities/default.json"));
  assert.deepEqual(main.webviews, ["main"]);
  assert.ok(main.permissions.includes("allow-workspace-ide"));
  assert.ok(!JSON.parse(read("capabilities/dashboard.json")).permissions.includes("allow-workspace-ide"));
});
