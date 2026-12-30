//! Drives CodeMirror through the native TypeScript language server, including unsaved project edits.
import test from "node:test";
import assert from "node:assert/strict";
import { project, local } from "./ide-project.mjs";

const sources = {
  "tsconfig.json": '{"compilerOptions":{"strict":true,"module":"commonjs","target":"es2022"}}',
  "player.ts":
    "export const player = {\n  /** Jump by a number of pixels. */\n  jump(height: number) { return height * 2 },\n  speed: 4\n};\n",
  "main.ts": "import { player } from './player';\nconst score: string = player.jump(2);\nplayer",
};
async function ready(p) {
  await p.open("main.ts");
  await p.page.locator(".ide-language[data-state=ready]").waitFor();
  await p.page.locator(".cm-lintRange-error").first().waitFor();
}
async function jumpToWord(p, word) {
  const row = p.editor.locator(".cm-line").filter({ hasText: "score" });
  const box = await row.evaluate((element, word) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const start = walker.currentNode.nodeValue.indexOf(word);
      if (start === -1) continue;
      const range = new Range();
      range.setStart(walker.currentNode, start);
      range.setEnd(walker.currentNode, start + word.length);
      const { x, y, width, height } = range.getBoundingClientRect();
      return { x: x + width / 2, y: y + height / 2 };
    }
    throw new Error("Cannot find " + word);
  }, word);
  await p.shell.mouse.click(box.x, box.y);
  return box;
}

test(
  "the editor only starts tools after trust and can show a real error at the offending line",
  local,
  async (t) => {
    const p = await project(t, sources, { trusted: false });
    await p.open("main.ts");
    const enable = p.button("信任项目并启用");
    await enable.waitFor();
    assert.ok(!p.calls.some((c) => c.request.type === "service"));
    await enable.click();
    await p.page.locator(".cm-lintRange-error").waitFor();
    await p.button("问题").click();
    await p.page
      .getByText(/Type 'number' is not assignable to type 'string'/)
      .first()
      .waitFor();
    await p.capture("diagnostics");
  },
);

test(
  "typing a dot in an unsaved TypeScript buffer offers real members, parameter info and hover documentation",
  local,
  async (t) => {
    const p = await project(t, sources);
    await ready(p);
    await p.editor.focus();
    await p.shell.keyboard.press("Control+End");
    await p.shell.keyboard.type(".");
    const list = p.page.locator(".cm-tooltip-autocomplete");
    await list.getByText("jump", { exact: true }).waitFor();
    await list.getByText("speed", { exact: true }).waitFor();
    await p.capture("completion");
    await list.getByText("jump", { exact: true }).click();
    await p.shell.keyboard.type("(");
    await p.page.locator(".cm-tooltip").filter({ hasText: "height" }).first().waitFor();
    await p.capture("signature");
    assert.match(await p.editor.innerText(), /player\.jump\(\)$/m);
    assert.equal(await p.disk("main.ts"), sources["main.ts"]);
    await p.shell.keyboard.press("Escape");
    const point = await jumpToWord(p, "jump");
    await p.shell.mouse.move(20, 20);
    await p.shell.mouse.move(point.x, point.y);
    await p.page.locator(".cm-tooltip").filter({ hasText: "Jump by a number" }).first().waitFor();
  },
);

test(
  "definition lookup survives reindexing and discards late results after a cursor move or edit",
  local,
  async (t) => {
    const p = await project(t, sources);
    await ready(p);
    const { shell, page, editor } = p;
    await page.evaluate(() => {
      const deliver = window.deliver;
      window.definitions = 0;
      window.deliver = (id, event) => {
        if (event.type === "message") {
          const msg = JSON.parse(event.data);
          if (
            Array.isArray(msg.result) &&
            (msg.result[0]?.uri || msg.result[0]?.targetUri)?.endsWith("player.ts")
          ) {
            window.definitions++;
            if (window.definitions === 3) {
              window.finishLookup = () => deliver(id, event);
              return;
            }
            if (window.definitions === 1 || window.definitions === 4) {
              const failure = JSON.stringify({
                jsonrpc: "2.0",
                id: msg.id,
                error: { code: -32801, message: "content modified" },
              });
              const send = () => deliver(id, { ...event, data: failure });
              if (window.definitions === 4) window.rejectDefinition = send;
              else send();
              return;
            }
          }
        }
        deliver(id, event);
      };
    });
    await jumpToWord(p, "jump");
    await shell.keyboard.press("F12");
    await page.waitForFunction(() => window.definitions === 2 || document.querySelector("[role=dialog]"));
    assert.equal(await page.evaluate(() => window.definitions), 2);
    await editor
      .getByText(/Jump by a number/)
      .first()
      .waitFor();
    await p.open("main.ts");
    await jumpToWord(p, "jump");
    await shell.keyboard.press("F12");
    await page.waitForFunction(() => !!window.finishLookup);
    await shell.keyboard.press("Control+End");
    await page.evaluate(() => window.finishLookup());
    await page.waitForFunction(
      () =>
        document.querySelector("[role=dialog]") ||
        document.querySelector(".ide-status")?.textContent.includes("player.ts"),
    );
    assert.match(await page.locator(".ide-status").innerText(), /main\.ts/);
    await page.getByText(/光标已移动/).waitFor();
    await shell.keyboard.press("Escape");
    await page.locator("[role=dialog]").waitFor({ state: "hidden" });
    await jumpToWord(p, "jump");
    await shell.keyboard.press("F12");
    await page.waitForFunction(() => !!window.rejectDefinition);
    await shell.keyboard.type("x");
    await page.evaluate(() => window.rejectDefinition());
    await page.getByText(/代码已更改/).waitFor();
    assert.equal(await page.evaluate(() => window.definitions), 4);
  },
);

test("F12 and Ctrl-click navigate between files and references include both tabs", local, async (t) => {
  const p = await project(t, sources);
  await ready(p);
  const { shell, page, editor } = p;
  await jumpToWord(p, "jump");
  await shell.keyboard.press("F12");
  await editor
    .getByText(/Jump by a number/)
    .first()
    .waitFor();
  await page.locator(".ide-status").getByText("3:7").waitFor();
  await shell.keyboard.press("Alt+F7");
  const results = page.getByRole("dialog", { name: "查找引用" });
  await results.getByText(/main.ts/).waitFor();
  await results.getByText(/player.ts/).waitFor();
  await results.getByText(/main.ts/).click();
  await editor.getByText(/score/).first().waitFor();
  const point = await jumpToWord(p, "jump");
  await shell.keyboard.down("Control");
  await shell.mouse.click(point.x, point.y);
  await shell.keyboard.up("Control");
  await editor
    .getByText(/Jump by a number/)
    .first()
    .waitFor();
});

test(
  "fast typing after accepting a method never waits for the server to resolve its documentation",
  local,
  async (t) => {
    const p = await project(t, sources);
    await ready(p);
    await p.page.evaluate(() => {
      const deliver = window.deliver;
      window.deliver = (id, event) => {
        if (event.type === "message") {
          const msg = JSON.parse(event.data);
          if (msg.result?.label === "jump") {
            window.releaseDocs = () => deliver(id, event);
            return;
          }
        }
        deliver(id, event);
      };
    });
    await p.editor.focus();
    await p.shell.keyboard.press("Control+End");
    await p.shell.keyboard.type(".");
    await p.page.locator(".cm-tooltip-autocomplete").getByText("jump", { exact: true }).click();
    await p.shell.keyboard.type("(9");
    await p.page.waitForFunction(() => !!window.releaseDocs);
    await p.page.evaluate(() => window.releaseDocs());
    assert.match(await p.editor.innerText(), /player\.jump\(9\)/);
  },
);

test(
  "a late auto-import keeps the function call and all characters typed after acceptance",
  local,
  async (t) => {
    const p = await project(t, {
      ...sources,
      "score.ts": "export function calculateTotalBonus() { return 42 }\n",
    });
    await ready(p);
    await p.page.evaluate(() => {
      const deliver = window.deliver;
      window.deliver = (id, event) => {
        if (event.type === "message" && JSON.parse(event.data).result?.label === "calculateTotalBonus") {
          window.releaseDocs = () => deliver(id, event);
          return;
        }
        deliver(id, event);
      };
    });
    await p.editor.focus();
    await p.shell.keyboard.press("Control+End");
    await p.shell.keyboard.press("Enter");
    await p.shell.keyboard.type("calculateTotal");
    await p.page
      .locator(".cm-tooltip-autocomplete")
      .getByText("calculateTotalBonus", { exact: true })
      .click();
    await p.shell.keyboard.type("()");
    await p.page.waitForFunction(() => !!window.releaseDocs);
    assert.match(await p.editor.innerText(), /calculateTotalBonus\(\)/);
    await p.page.evaluate(() => window.releaseDocs());
    await p.page.waitForFunction(() =>
      /import.*calculateTotalBonus.*score/.test(document.querySelector(".cm-content").innerText),
    );
    assert.match(await p.editor.innerText(), /calculateTotalBonus\(\)/);
  },
);

test("accepting an out-of-file symbol adds its missing import and keeps one undo step", local, async (t) => {
  const p = await project(t, {
    ...sources,
    "score.ts": "export function calculateTotalBonus() { return 42 }\n",
  });
  await ready(p);
  await p.editor.focus();
  await p.shell.keyboard.press("Control+End");
  await p.shell.keyboard.press("Enter");
  await p.shell.keyboard.type("calculateTotal");
  await p.page.locator(".cm-tooltip-autocomplete").getByText("calculateTotalBonus", { exact: true }).click();
  await p.page.waitForFunction(() =>
    /import.*calculateTotalBonus.*score/.test(document.querySelector(".cm-content").innerText),
  );
  await p.shell.keyboard.press("Control+z");
  assert.doesNotMatch(await p.editor.innerText(), /import.*calculateTotalBonus/);
  assert.match(await p.editor.innerText(), /calculateTotal$/m);
});

test("Alt+Enter applies a compiler quick fix with a reviewable import", local, async (t) => {
  const p = await project(t, { ...sources, "main.ts": "const score = player.jump(3);" });
  await ready(p);
  await jumpToWord(p, "player");
  await p.shell.keyboard.press("Alt+Enter");
  await p.page
    .getByRole("dialog", { name: "快速修复" })
    .getByText(/Add import.*player/i)
    .first()
    .click();
  await p.button("应用到编辑器").click();
  await p.page.waitForFunction(() =>
    /import.*player.*player/.test(document.querySelector(".cm-content").innerText),
  );
  await p.page.locator(".cm-lintRange-error").waitFor({ state: "hidden" });
});

test(
  "project symbol rename offers a cross-file preview and leaves disk alone until save",
  local,
  async (t) => {
    const p = await project(t, sources);
    await ready(p);
    await jumpToWord(p, "jump");
    await p.shell.keyboard.press("Shift+F6");
    await p.page.getByPlaceholder("新名称").fill("hop");
    await p.button("预览修改").click();
    await p.button("应用到编辑器").waitFor();
    await p.capture("rename");
    await p.button("应用到编辑器").click();
    await p.editor.getByText("hop", { exact: true }).first().waitFor();
    assert.equal(await p.disk("player.ts"), sources["player.ts"]);
    await p.button("保存全部").click();
    await p.button("保存全部").waitFor({ state: "hidden" });
    assert.match(await p.disk("main.ts"), /player.hop/);
    assert.match(await p.disk("player.ts"), /hop\(height/);
  },
);

test("structure, workspace symbols and formatting use project data", local, async (t) => {
  const p = await project(t, {
    ...sources,
    "main.ts": sources["main.ts"] + "\nfunction total(){return player.speed}",
  });
  await ready(p);
  await p.editor.focus();
  await p.shell.keyboard.press("Control+F12");
  await p.page.getByRole("dialog", { name: "文件结构" }).getByText("total", { exact: true }).click();
  await p.shell.keyboard.press("Control+Alt+l");
  await p.page.waitForFunction(() =>
    document.querySelector(".cm-content")?.innerText.includes("total() { return player.speed"),
  );
  await p.shell.keyboard.press("Shift");
  await p.shell.keyboard.press("Shift");
  const search = p.page.getByRole("dialog", { name: "随处搜索" });
  await search.locator("input").fill("jump");
  await search.getByText("jump", { exact: true }).first().click();
  await p.editor
    .getByText(/Jump by a number/)
    .first()
    .waitFor();
});

test(
  "a missing configured server reports its startup error and can be reset in the IDE",
  local,
  async (t) => {
    const p = await project(t, sources);
    await ready(p);
    await p.button("语言服务").click();
    const path = p.page.getByPlaceholder("typescript-language-server");
    await path.fill("queryone-missing-lsp-xyz");
    await p.button("保存并重启").click();
    await p.page.locator(".ide-language[data-state=failed]").waitFor();
    await p.button("语言服务").click();
    await p.page
      .getByText(/queryone-missing-lsp-xyz/)
      .first()
      .waitFor();
    await p.capture("language-error");
    await path.fill("");
    await p.button("保存并重启").click();
    await p.page.locator(".ide-language[data-state=ready]").waitFor();
    await p.page.locator(".cm-lintRange-error").first().waitFor();
  },
);

test("Python and JSON buffers format without a language-server formatter", local, async (t) => {
  const p = await project(t, { "game.py": 'score={"player":1}', "game.json": '{"player":1}' });
  for (const name of ["game.py", "game.json"]) {
    await p.open(name);
    await p.editor.focus();
    await p.shell.keyboard.press("Control+Alt+l");
    await p.page.waitForFunction(() =>
      document.querySelector(".cm-content")?.innerText.includes('"player": 1'),
    );
    assert.ok(!(await p.disk(name)).includes('"player": 1'));
  }
});

test("format on save is opt-in and never saves a snapshot overtaken by new edits", local, async (t) => {
  const p = await project(t, { "game.py": "x=1" });
  await p.open("game.py");
  await p.button("语言服务").click();
  await p.page.getByLabel("保存时格式化").check();
  await p.button("保存并重启").click();
  await p.editor.focus();
  await p.shell.keyboard.press("Control+End");
  await p.shell.keyboard.type("0");
  await p.shell.keyboard.press("Control+s");
  await p.button("保存全部").waitFor({ state: "hidden" });
  assert.equal(await p.disk("game.py"), "x = 10\n");
});
