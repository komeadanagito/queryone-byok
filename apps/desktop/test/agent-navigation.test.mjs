//! Checks the set of visible desktop agent configuration destinations.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
test("only the five supported agents have configuration destinations",()=>{
  const layout=readFileSync(new URL("../src/shell/AppLayout.tsx",import.meta.url),"utf8");
  assert.deepEqual([...layout.matchAll(/path: "\/harness\/(\w+)", label: "([^"]+)"/g)].map(m=>m[2]).sort(),
    ["Antigravity","Claude Code","Codex","Grok Build","OpenCode"]);
});

test("refresh skips discontinued agent requests and keeps Grok Build calls separate from OpenCode", () => {
  const read = path => readFileSync(new URL("../src/"+path,import.meta.url),"utf8");
  assert.equal(read("shared/store/appStore.ts").includes("api.zedHarness()"),false);
  const calls = read("features/calls/tokenParts.ts");
  assert.ok(calls.includes('"OpenCode"'));
  assert.ok(calls.includes("Grok Build"));
});

test("the OpenCode demo shows its JSON config and defaults to chat", () => {
  const demo = readFileSync(new URL("../src/demo/api.ts", import.meta.url),"utf8");
  assert.ok(demo.includes("~/.config/opencode/opencode.json"));
  assert.ok(demo.includes('id === "opencode" ? "chat"'));
});

test("changing agents discards the previous provider editor and late responses", () => {
  const routes = readFileSync(new URL("../src/App.tsx", import.meta.url), "utf8");
  for (const agent of ["opencode", "claude_code", "codex"]) {
    assert.ok(routes.includes(`<AgentProviderPage key="${agent}" agentId="${agent}"`));
  }
});

test("the demo returns a quota list before resolving the general agent snapshot", () => {
  const demo = readFileSync(new URL("../src/demo/api.ts", import.meta.url),"utf8");
  const quotas = demo.indexOf('path.endsWith("/quotas")');
  assert.ok(quotas >= 0 && quotas < demo.indexOf('if (path.startsWith("/agents/"))'));
});

test("Codex shows a read-only auth.json preview beside its editable TOML", () => {
  const page = readFileSync(new URL("../src/features/agents/AgentProviderPage.tsx", import.meta.url), "utf8");
  assert.ok(page.includes("snapshot?.status.auth_preview"));
  assert.ok(/<textarea[^>]*aria-label="Codex auth.json"[^>]*readOnly/.test(page));
  assert.ok(page.includes('aria-label="Codex config.toml"'));
});

test("official sign-in stays inside account management and keeps saved auth files reachable", () => {
  const page = readFileSync(new URL("../src/features/agents/AgentProviderPage.tsx", import.meta.url), "utf8");
  assert.equal(page.includes("openTerminalWithCommand"), false);
  assert.ok(page.includes("<AccountManager"));
  assert.ok(page.includes("setAuthProfileModalOpen(true)"));
});

test('plugin configuration is embedded in agent pages instead of a standalone destination', () => {
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8');
  const layout = readFileSync(new URL('../src/shell/AppLayout.tsx', import.meta.url), 'utf8');
  assert.equal(app.includes('PluginManagementPage'), false);
  assert.equal(app.includes('path="plugins"'), false);
  assert.equal(layout.includes('path: "/plugins"'), false);
});
