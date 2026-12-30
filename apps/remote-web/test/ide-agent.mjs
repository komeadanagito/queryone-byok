//! Verifies that only intentional IDE actions supply editor and test context to Agent.
import test from "node:test";
import assert from "node:assert/strict";
import { project, local } from "./ide-project.mjs";

const snapshot = (p) =>
  p.page.evaluate(() => {
    const s = window.ideTest.useRemoteStore.getState();
    return {
      quotes: s.quotesByKey["session:one"],
      draft: s.draftTextByKey["session:one"],
      sent: window.commands.filter((c) => c.type === "send"),
    };
  });

async function modelFixture(t) {
  const p = await project(t, { "game.txt": "const lives = ;\n", "next.txt": "unrelated" });
  await p.page.evaluate(() => {
    const { host } = window.ideTest;
    window.suggestions = [];
    window.choices = [];
    host.addEventListener("ide-completion-model", (event) => {
      event.preventDefault();
      window.choices.push(event.detail.model);
      event.detail.resolve(window.cancelPicker ? null : "chosen");
    });
    host.addEventListener(
      "workspace-tool",
      (event) => {
        const { value, action } = event.detail;
        if (action !== "ide" || value.request.type !== "complete") return;
        event.preventDefault();
        event.stopImmediatePropagation();
        window.suggestions.push(value);
      },
      true,
    );
  });
  await p.open("game.txt");
  await p.editor.focus();
  await p.shell.keyboard.press("Control+Home");
  await p.shell.keyboard.press("End");
  await p.shell.keyboard.press("ArrowLeft");
  const press = (key) => p.shell.keyboard.press(key);
  const suggest = async (n) => {
    await press("Alt+Backslash");
    await p.page.waitForFunction((n) => window.suggestions.length === n, n);
  };
  return { ...p, press, suggest, ghost: p.page.locator(".ide-ghost") };
}

test(
  "AI suggests on request only, preserves suffix, supports Tab, undo and Escape and keeps chats clean",
  local,
  async (t) => {
    const p = await modelFixture(t);
    assert.equal(await p.page.evaluate(() => window.suggestions.length), 0);
    await p.suggest(1);
    const request = await p.page.evaluate(() => {
      window.suggestions[0].resolve("42");
      return window.suggestions[0].request;
    });
    assert.deepEqual(request, {
      type: "complete",
      path: "game.txt",
      before: "const lives = ",
      after: ";\n",
      model: "chosen",
    });
    await p.ghost
      .getByText("42", { exact: true })
      .or(p.page.locator(".ide-ghost").filter({ hasText: "42" }))
      .first()
      .waitFor();
    await p.capture("inline");
    assert.equal(await p.disk("game.txt"), "const lives = ;\n");
    await p.press("Tab");
    await p.ghost.waitFor({ state: "detached" });
    assert.match(await p.editor.innerText(), /const lives = 42;/);
    await p.press("Control+z");
    assert.match(await p.editor.innerText(), /const lives = ;/);
    await p.suggest(2);
    await p.page.evaluate(() => window.suggestions[1].resolve("another"));
    await p.ghost.waitFor();
    await p.press("Escape");
    await p.ghost.waitFor({ state: "detached" });
    assert.doesNotMatch(await p.editor.innerText(), /another/);
    assert.equal(await p.page.evaluate(() => window.choices.length), 1);
    assert.equal(
      await p.page.evaluate(
        () => window.commands.filter((c) => ["side_chat", "send"].includes(c.type)).length,
      ),
      0,
    );
  },
);

test(
  "a cancelled model picker, an edited prefix, and a different tab all prevent stale AI completions",
  local,
  async (t) => {
    const p = await modelFixture(t);
    await p.page.evaluate(() => {
      window.cancelPicker = true;
    });
    await p.press("Alt+Backslash");
    await p.page.waitForFunction(() => window.choices.length === 1);
    assert.equal(await p.page.evaluate(() => window.suggestions.length), 0);
    await p.page.evaluate(() => {
      window.cancelPicker = false;
    });
    await p.suggest(1);
    await p.shell.keyboard.type("3");
    await p.page.waitForFunction(() => window.suggestions[0].signal.aborted);
    await p.page.evaluate(() => window.suggestions[0].resolve("stale"));
    await p.suggest(2);
    await p.open("next.txt");
    await p.page.waitForFunction(() => window.suggestions[1].signal.aborted);
    await p.page.evaluate(() => window.suggestions[1].resolve("stale"));
    await p.open("game.txt");
    assert.equal(await p.ghost.count(), 0);
    assert.match(await p.editor.innerText(), /const lives = 3;/);
  },
);

test(
  "repeated Shift selections reach Agent and only two standalone Shift taps open search",
  local,
  async (t) => {
    const p = await project(t, { "source.txt": "first\nsecond\nthird\nfourth" });
    await p.open("source.txt");
    await p.editor.focus();
    const keyboard = p.shell.keyboard;
    const search = p.page.getByRole("dialog", { name: "随处搜索" });
    await keyboard.press("Control+Home");
    await keyboard.press("Shift+ArrowDown");
    await keyboard.press("Shift+ArrowDown");
    await keyboard.press("Shift+End");
    await keyboard.press("Control+l");
    assert.equal(await search.count(), 0);
    assert.match((await snapshot(p)).quotes[0], /first\nsecond\nthird/);
    await p.editor.focus();
    await keyboard.press("Shift");
    await keyboard.press("Shift+ArrowRight");
    assert.equal(await search.count(), 0);
    await keyboard.press("Shift");
    await keyboard.press("Shift");
    await search.waitFor();
  },
);

test(
  "adding selected unsaved code reveals Agent and preserves the existing draft without sending it",
  local,
  async (t) => {
    const p = await project(t, { "sample.txt": "private\nselected\nother" });
    await p.open("sample.txt");
    await p.button("对话栏").click();
    await p.page.evaluate(() =>
      window.ideTest.useRemoteStore.getState().setDraftText("session:one", "请解释"),
    );
    await p.editor.focus();
    await p.shell.keyboard.press("Control+Home");
    await p.shell.keyboard.press("ArrowDown");
    await p.shell.keyboard.type("new ");
    await p.shell.keyboard.press("Home");
    await p.shell.keyboard.press("Shift+End");
    await p.shell.keyboard.press("Control+l");
    const state = await snapshot(p);
    assert.equal(state.draft, "请解释");
    assert.equal(state.sent.length, 0);
    assert.match(state.quotes?.[0] ?? "", /sample\.txt:2:1/);
    assert.match(state.quotes[0], /new selected/);
    assert.doesNotMatch(state.quotes[0], /private|other/);
    await p.page.locator("[data-project-ide][data-chat=true]").waitFor();
    await p.button("工作区工具").click();
    await p.button("添加到 Agent").click();
    assert.deepEqual((await snapshot(p)).quotes, state.quotes);
  },
);

test(
  "an explicitly requested test repair sends the failing command and evidence only to this project",
  local,
  async (t) => {
    const p = await project(t, {
      "package.json": JSON.stringify({ scripts: { test: "node run.cjs" } }),
      "run.cjs": 'console.error("run.cjs:2:1: assertion failed");\nprocess.exit(7);',
    });
    await p.button("运行测试").click();
    await p.page.locator(".ide-execution[data-state=failed]").waitFor();
    assert.deepEqual((await snapshot(p)).sent, []);
    await p.button("发送给 Agent 修复").click();
    const { sent } = await snapshot(p);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].session, "one");
    assert.match(sent[0].text, /npm run test/);
    assert.match(sent[0].text, /run.cjs:2:1: assertion failed/);
    assert.match(sent[0].text, /重新运行/);
  },
);

test(
  "a diagnostic can be attached for repair without silently submitting someone's pending draft",
  local,
  async (t) => {
    const p = await project(t, { "main.ts": "const a:string = 42;" });
    await p.open("main.ts");
    await p.page.locator(".cm-lintRange-error").waitFor();
    await p.page.evaluate(() =>
      window.ideTest.useRemoteStore.getState().setDraftText("session:one", "我的草稿"),
    );
    await p.button("问题").click();
    await p.button("添加到 Agent").first().click();
    const s = await snapshot(p);
    assert.deepEqual(s.sent, []);
    assert.equal(s.draft, "我的草稿");
    assert.match(s.quotes[0], /main.ts:1:7/);
    assert.match(s.quotes[0], /not assignable/);
  },
);
