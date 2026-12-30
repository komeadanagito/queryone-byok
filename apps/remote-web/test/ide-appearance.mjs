//! Checks workbench geometry and keyboard interactions with a real project in the desktop iframe.
import assert from "node:assert/strict";
import test from "node:test";
import { local, project } from "./ide-project.mjs";

const manifest = `[workspace]
members = [
    "server",
    "apps/desktop/src-tauri",
    "apps/remote-relay",
    "crates/semble-core",
    "crates/remote-client",
    "crates/ide",
    "apps/semantic-mcp",
    "support/benchmarks/semble",
]
resolver = "2"

# Keep local Cargo builds compact. Full dependency debug info and incremental
# compilation dominate target/ size in this workspace, while line tables in
# our own crates are enough for normal backtraces and source-level debugging.
[profile.dev]
debug = 1
incremental = false

[profile.dev.package."*"]
debug = 0

[profile.test]
debug = 1
incremental = false

[profile.test.package."*"]
debug = 0

# byok-semantic ships inside the workspace-symbols VSIX, so its release build
# trades build time for binary size. Only the release workflow uses it, so the
# desktop app's release profile is untouched.
[profile.vsix]
inherits = "release"
strip = true
lto = true
codegen-units = 1
`;

async function workbench(t) {
  const p = await project(
    t,
    { "Cargo.toml": manifest, "Cargo.lock": "version = 4", "src/main.py": "print(1)", "README.md": "# Demo" },
    { width: 1523 },
  );
  await p.shell.setViewportSize({ width: 1523, height: 933 });
  await p.button("对话栏").click();
  await p.open("Cargo.lock");
  await p.open("Cargo.toml");
  await p.page.evaluate(() => document.fonts.ready);
  return p;
}

test(
  "the project rows, tab strip and code align on the IDE grid without moving on selection",
  local,
  async (t) => {
    const p = await workbench(t);
    const file = p.tree.getByText("Cargo.toml", { exact: true });
    const row = file.locator("..");
    const first = p.page.locator(".cm-line").first();
    await p.capture("project-grid");
    const tab = p.page.locator(".ide-tabs");
    assert.equal((await p.page.locator("[data-ide-toolbar]").boundingBox()).height, 40);
    const folder = p.tree.getByText("src", { exact: true });
    const root = p.tree.locator("button").first();
    const before = await file.boundingBox();
    await file.click();
    assert.deepEqual(await file.boundingBox(), before);
    assert.equal((await row.boundingBox()).height, 24);
    assert.equal((await root.boundingBox()).x, (await row.boundingBox()).x);
    assert.equal((await folder.boundingBox()).x, before.x);
    assert.equal((await tab.boundingBox()).height, 41);
    assert.equal((await first.boundingBox()).height, 22);
    assert.equal((await first.boundingBox()).y, (await tab.boundingBox()).y + 41);
    const gutter = await p.page.locator(".cm-gutters").boundingBox();
    assert.ok(Math.abs(gutter.width - 65) < 2, JSON.stringify(gutter));
    assert.equal(await first.evaluate((el) => getComputedStyle(el).fontSize), "14px");
    const comment = p.page
      .locator(".cm-line")
      .filter({ hasText: "Keep local Cargo" })
      .locator("span")
      .first();
    assert.equal(await comment.evaluate((el) => getComputedStyle(el).fontStyle), "italic");
    await p.page
      .locator(".cm-foldGutter .cm-gutterElement:visible")
      .filter({ has: p.page.locator("span") })
      .first()
      .click();
    await p.page.locator(".cm-foldPlaceholder").first().waitFor();
  },
);

test(
  "Cargo profile completion aligns keys with the caret, explains them and inserts valid TOML",
  local,
  async (t) => {
    const p = await workbench(t);
    await p.editor.focus();
    await p.shell.keyboard.press("Control+Home");
    for (let i = 1; i < 23; i++) await p.shell.keyboard.press("ArrowDown");
    await p.shell.keyboard.type("s");
    const popup = p.page.locator(".cm-tooltip-autocomplete");
    await popup.waitFor();
    await p.page.waitForFunction(
      () => document.querySelector(".cm-tooltip-autocomplete").getBoundingClientRect().top > 0,
    );
    await p.page.locator(".cm-lintRange-error").first().waitFor();
    await p.capture("profile-completion");
    const labels = popup.locator(".cm-completionLabel");
    const values = await labels.allTextContents();
    assert.deepEqual(values.slice(0, 2), ["split-debuginfo", "strip"]);
    assert.ok(values.includes("codegen-units") && !values.includes("debug"));
    assert.match(await popup.innerText(), /SplitDebuginfo/);
    const box = await popup.boundingBox();
    assert.equal(box.width, 500);
    assert.equal(box.height, 178);
    assert.equal((await popup.getByRole("option").first().boundingBox()).height, 24);
    const line = p.page.locator(".cm-activeLine");
    const source = await line.evaluate(
      (el) => el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft),
    );
    assert.ok(Math.abs((await labels.first().boundingBox()).x - source) <= 2);
    const strip = await p.shell.screenshot({
      clip: { x: Math.round(source), y: Math.floor(box.y) - 5, width: 18, height: 5 },
    });
    const visible = await p.shell.evaluate(async (png) => {
      const image = new Image();
      image.src = "data:image/png;base64," + png;
      await image.decode();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.drawImage(image, 0, 0);
      const pixels = ctx.getImageData(0, 0, image.width, image.height).data;
      let red = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] > pixels[i + 1] + 65 && pixels[i] > pixels[i + 2] + 65) red++;
      }
      return red;
    }, strip.toString("base64"));
    assert.ok(
      visible >= 4,
      "the diagnostic squiggle must remain visible above completion, found " + visible + " red pixels",
    );
    assert.equal(await p.page.locator(".cm-foldGutter .ide-unsaved-line").count(), 1);
    await p.shell.keyboard.press("ArrowDown");
    await p.shell.keyboard.press("Enter");
    await popup.waitFor({ state: "hidden" });
    assert.match(await line.innerText(), /^strip\s*=\s*/);
    await p.shell.keyboard.type("true");
    await p.page.locator(".cm-lintRange-error").first().waitFor({ state: "hidden" });
    await p.shell.keyboard.press("Control+s");
    await p.page.waitForFunction(() => document.querySelector(".cm-activeLine").textContent.includes("true"));
    await p.page.getByRole("button", { name: "没有发现问题", exact: true }).waitFor();
    await p.page.locator(".cm-foldGutter .ide-unsaved-line").waitFor({ state: "detached" });
    assert.match(await p.disk("Cargo.toml"), /^strip = true\n\n?\[profile.test\]/m);
  },
);

test("syntax errors lead from the editor to the problems list and clear after undo", local, async (t) => {
  const p = await workbench(t);
  await p.editor.focus();
  await p.shell.keyboard.press("Control+End");
  await p.shell.keyboard.type("bad =");
  await p.page.locator(".cm-lintRange-error").waitFor({ timeout: 3000 });
  await p.shell.keyboard.press("Control+Home");
  const next = p.button("下一个问题");
  await next.waitFor({ timeout: 2000 });
  await next.click();
  await p.page.locator(".cm-activeLine").filter({ hasText: "bad" }).waitFor();
  await p.button("查看文件问题").click();
  const dialog = p.page.getByRole("dialog", { name: "问题" });
  await dialog
    .getByText(/Invalid TOML/)
    .first()
    .waitFor();
  await p.shell.keyboard.press("Escape");
  await p.editor.focus();
  await p.shell.keyboard.press("Control+z");
  await p.button("没有发现问题").waitFor();
  assert.equal(await p.page.locator(".cm-foldGutter .ide-unsaved-line").count(), 0);
});

test(
  "new Python files are offered from the project toolbar without dimming the open document",
  local,
  async (t) => {
    const p = await workbench(t);
    await p.button("新建").click();
    await p.button("Python 文件").click();
    await p.page.getByRole("dialog", { name: "新建 Python 文件" }).waitFor();
    await p.capture("new-python");
    await p.shell.keyboard.press("Escape");
    assert.equal(await p.page.getByRole("dialog").count(), 0);
  },
);

test(
  "file navigation and editor search use compact controls while the code behind them stays sharp",
  local,
  async (t) => {
    const p = await workbench(t);
    await p.editor.focus();
    await p.shell.keyboard.press("Control+Shift+n");
    const finder = p.page.getByRole("dialog");
    await finder.waitFor();
    const option = finder.getByRole("option").first();
    await option.waitFor();
    await p.capture("go-to-file");
    assert.equal((await option.boundingBox()).height, 24);
    assert.equal(await finder.evaluate((el) => getComputedStyle(el).borderRadius), "8px");
    assert.equal(
      await p.page.locator(".dialog-backdrop").evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgba(0, 0, 0, 0)",
    );
    await p.shell.keyboard.press("Escape");
    await p.editor.focus();
    await p.shell.keyboard.press("Control+f");
    const search = p.page.locator(".cm-search");
    await search.waitFor();
    await p.capture("in-file");
    assert.ok((await search.boundingBox()).height <= 42);
    assert.equal(await search.evaluate((el) => el.scrollWidth > el.clientWidth), false);
    await p.shell.keyboard.type("debug");
    await search.getByRole("button", { name: "显示替换", exact: true }).click();
    await search.getByRole("textbox", { name: "替换" }).fill("trace");
    await search.getByRole("button", { name: "全部替换", exact: true }).click();
    await p.shell.keyboard.press("Escape");
    assert.equal(await search.count(), 0);
    assert.equal(await p.editor.evaluate((el) => el === document.activeElement), true);
    assert.match(await p.editor.innerText(), /trace = 0/);
    await p.shell.keyboard.press("Control+z");
    assert.match(await p.editor.innerText(), /debug = 0/);
    await p.shell.keyboard.press("Control+r");
    await search.getByRole("textbox", { name: "替换" }).waitFor();
    await p.capture("replace-in-file");
    await p.shell.keyboard.press("Escape");
  },
);

test("a local JSON error belongs to its file and cannot light up another tab", local, async (t) => {
  const p = await project(t, { "good.json": '{"value":1}', "bad.json": '{"missing":}' });
  await p.open("bad.json");
  await p.button("查看文件问题").waitFor({ timeout: 3000 });
  await p.open("good.json");
  await p.button("没有发现问题").waitFor();
  assert.equal(await p.button("下一个问题").count(), 0);
  await p.button("问题").click();
  const list = p.page.getByRole("dialog", { name: "问题" });
  await list
    .getByText(/bad\.json/)
    .first()
    .waitFor();
  assert.equal(await list.getByText(/good\.json/).count(), 0);
});

test("compact find retains case, regex and keyboard navigation in a narrow editor", local, async (t) => {
  const p = await project(t, { "note.txt": "Green green\nGreener\nGREEN\n" }, { width: 1080 });
  await p.open("note.txt");
  await p.shell.keyboard.press("Control+f");
  const search = p.page.locator(".cm-search");
  const input = search.getByRole("textbox", { name: "查找" });
  await input.fill("Green");
  await search.getByRole("button", { name: "区分大小写" }).click();
  await search.getByRole("button", { name: "全字匹配" }).click();
  await search
    .getByText("1/1", { exact: true })
    .or(search.getByText("0/1", { exact: true }))
    .first()
    .waitFor({ timeout: 2500 });
  assert.ok(await search.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await search.getByRole("button", { name: "正则表达式" }).click();
  await input.fill("[");
  assert.equal(await input.getAttribute("aria-invalid"), "true");
  await input.fill("G.*n");
  await input.press("Enter");
  await input.press("Escape");
  assert.equal(await search.count(), 0);
});

test(
  "the right tool strip recovers project alerts and chat when the editor has all the space",
  local,
  async (t) => {
    const p = await workbench(t);
    const rail = p.page.getByRole("navigation", { name: "辅助工具" });
    assert.equal(await rail.count(), 1);
    const rect = await rail.boundingBox();
    assert.equal(rect.x, 1481);
    assert.equal(Math.round(rect.width), 42);
    await rail.getByRole("button", { name: "项目问题" }).click();
    await p.page.getByRole("dialog", { name: "问题" }).waitFor();
    await p.shell.keyboard.press("Escape");
    await rail.getByRole("button", { name: "打开对话栏" }).click();
    assert.equal(await rail.count(), 0);
    assert.equal(await p.page.locator("[data-chat-tabs]").isVisible(), true);
    assert.equal(await p.page.getByRole("navigation", { name: "项目对话" }).count(), 0);
    await p.button("对话栏").click();
    await p.shell.setViewportSize({ width: 900, height: 630 });
    assert.equal(await rail.isVisible(), false);
  },
);

test(
  "search everywhere keeps the query and keyboard focus when changing result categories",
  local,
  async (t) => {
    const p = await workbench(t);
    await p.shell.keyboard.press("Shift");
    await p.shell.keyboard.press("Shift");
    const dialog = p.page.getByRole("dialog", { name: "随处搜索" });
    const input = dialog.getByRole("searchbox");
    await input.fill("语言服务");
    assert.deepEqual(await dialog.getByRole("tab").allTextContents(), ["全部", "文件", "符号", "操作"]);
    await dialog.getByRole("tab", { name: "操作" }).click();
    assert.equal(await input.inputValue(), "语言服务");
    assert.equal(await input.evaluate((el) => document.activeElement === el), true);
    const results = dialog.getByRole("option");
    assert.deepEqual(await results.allTextContents(), ["语言服务"]);
    await p.capture("actions");
    await input.press("Enter");
    await p.page.getByRole("dialog", { name: "语言服务" }).waitFor();
    await p.shell.keyboard.press("Escape");
    await p.shell.keyboard.press("Shift");
    await p.shell.keyboard.press("Shift");
    await dialog.getByRole("tab", { name: "文件" }).click();
    assert.equal(await results.count(), 1);
    await results.filter({ hasText: "Cargo.lock" }).click();
    await p.page.locator(".ide-breadcrumbs").getByText("Cargo.lock").waitFor();
  },
);

test(
  "menus, language settings and run configurations keep compact controls in light and dark windows",
  local,
  async (t) => {
    const p = await workbench(t);
    const dialog = p.page.getByRole("dialog");
    const active = p.page.locator("[data-slot=popover-popup]");
    const close = async () => {
      await p.shell.keyboard.press("Escape");
      await p.page
        .locator("[data-slot=popover-popup],[data-slot=dialog-popup]")
        .first()
        .waitFor({ state: "detached" });
    };
    const check = async (panel) => {
      const bounds = await panel.boundingBox();
      const { width, height } = p.shell.viewportSize();
      assert.ok(
        bounds.x >= 0 &&
          bounds.y >= 0 &&
          bounds.x + bounds.width <= width &&
          bounds.y + bounds.height <= height,
        JSON.stringify(bounds),
      );
      const style = await panel.evaluate((el) => {
        const s = getComputedStyle(el);
        return [s.borderRadius, s.fontSize, s.backdropFilter || s.webkitBackdropFilter, s.backgroundColor];
      });
      assert.deepEqual(style.slice(0, 3), ["8px", "13px", "none"]);
      assert.equal(style[3], width === 900 ? "rgb(43, 45, 48)" : "rgb(255, 255, 255)");
    };
    for (const dark of [false, true]) {
      if (dark) {
        await p.shell.setViewportSize({ width: 900, height: 620 });
        await p.page.evaluate(() => document.documentElement.classList.add("dark"));
      }
      const capture = (name) => p.capture(name + (dark ? "-dark" : ""));
      for (const [button, shot] of [
        ["切换项目", "switcher"],
        ["项目操作", "project-actions"],
        ["新建", "new-menu"],
        ["工作区工具", "workspace-tools"],
        ["运行配置", "profiles"],
      ]) {
        await p.button(button).click();
        await active.waitFor();
        await capture(shot);
        await check(active);
        if (button !== "切换项目") {
          const heights = await active
            .getByRole("button")
            .evaluateAll((buttons) =>
              buttons
                .filter((b) => b.getAttribute("aria-label") || b.innerText.trim())
                .map((b) => b.getBoundingClientRect().height),
            );
          assert.ok(heights.length && heights.every((h) => h === 24), button + " " + heights.join(","));
        }
        if (button === "运行配置") {
          await p.button("编辑运行配置").click();
          await dialog.getByLabel("配置名称").waitFor();
          await check(dialog);
          await capture("configuration");
          assert.equal((await dialog.getByLabel("配置名称").boundingBox()).height, 28);
        }
        await close();
      }
      await p.button("语言服务").click();
      await dialog.getByText("Pyright", { exact: true }).waitFor();
      await check(dialog);
      await capture("settings");
      await p.button("Pyright").click();
      assert.equal(await p.button("Pyright").getAttribute("aria-pressed"), "true");
      assert.equal((await p.button("Pyright").boundingBox()).height, 36);
      assert.equal(await p.button("Pyright").evaluate((el) => getComputedStyle(el, "::after").height), "3px");
      const checkBox = dialog.getByRole("checkbox");
      assert.equal(await checkBox.evaluate((el) => getComputedStyle(el).borderRadius), "3px");
      await checkBox.check();
      assert.equal(await checkBox.isChecked(), true);
      await checkBox.uncheck();
      assert.ok((await dialog.locator("input[placeholder]").first().boundingBox()).height === 28);
      await close();
      await p.tree.getByText("Cargo.toml", { exact: true }).click({ button: "right" });
      const menu = p.page.getByRole("menu");
      await menu.waitFor();
      await check(menu);
      await capture("context");
      assert.equal((await menu.getByRole("menuitem").first().boundingBox()).height, 24);
      await p.shell.keyboard.press("Escape");
      await p.button("新建").click();
      await p.button("Python 文件").click();
      await dialog.getByRole("option").first().waitFor();
      await check(dialog);
      await capture("python-file");
      await close();
    }
  },
);

test(
  "project search highlights the match on one 24px row and previews only requested replacements",
  local,
  async (t) => {
    const p = await workbench(t);
    await p.shell.keyboard.press("Control+Shift+r");
    const dialog = p.page.getByRole("dialog");
    await dialog.getByPlaceholder("在项目中查找").fill("resolver");
    await dialog.getByPlaceholder("替换为").fill("version");
    const hit = dialog.getByRole("option").first();
    await hit.waitFor();
    await p.capture("project-search");
    assert.equal((await hit.boundingBox()).height, 24);
    assert.equal(await hit.locator("mark").innerText(), "resolver");
    assert.ok(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await p.shell.keyboard.press("Escape");
    assert.equal(await p.disk("Cargo.toml"), manifest);
  },
);

test(
  "error marks on the scrollbar jump to the affected line and follow undo, redo and tab changes",
  local,
  async (t) => {
    const p = await project(t, {
      "broken.toml": "[package]\nname = 'app'\n" + "# more\n".repeat(140) + "bad =\n",
      "correct.json": "{}",
    });
    await p.open("broken.toml");
    await p.button("查看文件问题").waitFor();
    const mark = p.page.getByRole("button", { name: /第 143 行.*TOML/ });
    assert.equal(await mark.count(), 1);
    const viewport = await p.page.locator(".cm-scroller").boundingBox();
    const rect = await mark.boundingBox();
    assert.ok(rect.x >= viewport.x + viewport.width && rect.y > viewport.y + viewport.height * 0.92);
    await mark.click();
    await p.page.locator(".cm-activeLine").filter({ hasText: "bad" }).waitFor();
    assert.equal(await p.editor.evaluate((el) => el === document.activeElement), true);
    await p.shell.keyboard.press("End");
    await p.shell.keyboard.type(" 42");
    await p.button("没有发现问题").waitFor();
    assert.equal(await mark.count(), 0);
    await p.shell.keyboard.press("Control+z");
    await mark.waitFor();
    await p.shell.keyboard.press("Control+Home");
    await p.shell.keyboard.press("F2");
    await p.page.locator(".cm-activeLine").filter({ hasText: "bad" }).waitFor();
    await p.open("correct.json");
    assert.equal(await mark.count(), 0);
    await p.open("broken.toml");
    await mark.waitFor();
    await p.shell.keyboard.press("Control+Shift+z");
    await p.button("没有发现问题").waitFor();
    assert.equal(await mark.count(), 0);
  },
);

test(
  "Alt+Insert keeps the focused folder selected behind the Python chooser and Escape returns there",
  local,
  async (t) => {
    const p = await workbench(t);
    const dir = p.tree.locator('button[data-entry="src"]');
    await dir.focus();
    const trail = p.page.locator(".ide-breadcrumbs");
    assert.equal(await trail.locator("span").last().innerText(), "src");
    await p.shell.keyboard.press("ArrowDown");
    assert.notEqual(await trail.locator("span").last().innerText(), "src");
    assert.equal(await p.tree.locator("[aria-current=true]").count(), 1);
    await p.shell.keyboard.press("ArrowUp");
    await p.shell.keyboard.press("Alt+Insert");
    const menu = p.page.locator(".ide-new-menu");
    await menu.waitFor({ timeout: 1700 });
    await p.shell.keyboard.press("ArrowUp");
    const python = p.button("Python 文件");
    assert.equal(await python.evaluate((el) => el === document.activeElement), true);
    await p.shell.keyboard.press("Enter");
    const dialog = p.page.getByRole("dialog", { name: "新建 Python 文件" });
    await dialog.waitFor();
    assert.equal(await dir.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(223, 225, 229)");
    assert.equal(await trail.locator("span").last().innerText(), "src");
    assert.equal(await trail.locator("span").last().locator("svg.lucide-folder").count(), 1);
    assert.equal(await p.tree.locator("[aria-current=true]").count(), 1);
    assert.equal(await dir.getAttribute("aria-current"), "true");
    const name = dialog.getByRole("textbox");
    await name.fill("..");
    await name.press("Enter");
    await dialog.getByRole("alert").waitFor();
    await name.fill("next");
    const create = dialog.getByRole("button", { name: "创建" });
    assert.ok((await create.boundingBox()).width >= 22);
    await name.press("Escape");
    await p.page.waitForFunction(() => document.activeElement?.getAttribute("data-entry") === "src");
    await p.editor.focus();
    assert.equal(await trail.locator("span").last().innerText(), "Cargo.toml");
    assert.equal(await p.tree.locator("[aria-current=true]").getAttribute("data-entry"), "Cargo.toml");
    await p.shell.keyboard.press("Alt+Insert");
    assert.equal(await menu.count(), 0);
  },
);

test(
  "a compact editor keeps completion readable in dark mode when the caret is next to the right edge",
  local,
  async (t) => {
    const p = await project(
      t,
      { "Cargo.toml": '[package]\nname = "sample"\n[profile.release]\n' },
      { width: 1080 },
    );
    await p.page.evaluate(() => document.documentElement.classList.add("dark"));
    await p.open("Cargo.toml");
    await p.shell.keyboard.press("Control+End");
    await p.shell.keyboard.type(" ".repeat(46) + "s");
    const popup = p.page.locator(".cm-tooltip-autocomplete");
    await popup.waitFor({ timeout: 3500 });
    const box = await popup.boundingBox();
    assert.ok(
      box.x > 0 && box.x + box.width <= 1080 && box.y > 40 && box.y + box.height < 830,
      JSON.stringify(box),
    );
    assert.equal(await popup.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(43, 45, 48)");
    assert.equal(await popup.locator("ul").evaluate((el) => el.scrollWidth > el.clientWidth), false);
    await p.capture("completion-dark");
    await p.shell.keyboard.press("Tab");
    await popup.waitFor({ state: "detached" });
    assert.match(await p.editor.innerText(), /split-debuginfo\s*=/);
    await p.shell.keyboard.press("Control+z");
    assert.doesNotMatch(await p.editor.innerText(), /split-debuginfo/);
  },
);

test(
  "comments and trailing commas in a TypeScript config stay gray without hiding real JSON errors",
  local,
  async (t) => {
    const sample = '{\n  // shared settings\n  "compilerOptions": {"strict": true,},\n}\n';
    const p = await project(t, {
      "tsconfig.app.json": sample,
      "strict.json": sample,
      "settings.jsonc": sample,
    });
    await p.open("strict.json");
    await p.button("查看文件问题").waitFor({ timeout: 1600 });
    for (const file of ["tsconfig.app.json", "settings.jsonc"]) {
      await p.open(file);
      await p.button("没有发现问题").waitFor({ timeout: 1600 });
      const comment = p.page
        .locator(".cm-line")
        .filter({ hasText: "shared settings" })
        .locator("span")
        .first();
      assert.equal(await comment.evaluate((el) => getComputedStyle(el).fontStyle), "italic");
      await p.shell.keyboard.press("Control+End");
      await p.shell.keyboard.insertText("]");
      await p.button("查看文件问题").waitFor({ timeout: 1600 });
    }
  },
);

test("marking a tab unsaved never shifts its close button or the tabs to its right", local, async (t) => {
  const p = await workbench(t);
  await p.open("README.md");
  const cargo = p.page.getByRole("tab", { name: "Cargo.toml", exact: true });
  await cargo.click();
  const close = p.button("关闭 Cargo.toml");
  const next = p.page.getByRole("tab", { name: "README.md", exact: true });
  const baseline = [await close.boundingBox(), await next.boundingBox()];
  await p.editor.focus();
  await p.shell.keyboard.press("Control+End");
  await p.shell.keyboard.insertText("# changed");
  await p.button("保存全部").waitFor();
  assert.deepEqual([await close.boundingBox(), await next.boundingBox()], baseline);
  assert.equal(await cargo.getAttribute("aria-description"), "未保存");
  await p.shell.keyboard.press("Control+z");
  await p.button("保存全部").waitFor({ state: "hidden" });
  assert.equal(await cargo.getAttribute("aria-description"), null);
  assert.deepEqual([await close.boundingBox(), await next.boundingBox()], baseline);
});

test(
  "the cursor position and Ctrl+G open the same line dialog with one-based columns and predictable focus",
  local,
  async (t) => {
    const p = await workbench(t);
    const position = p.page.locator(".ide-status").getByRole("button", { name: "转到行和列" });
    assert.equal(await position.count(), 1);
    assert.equal(await position.innerText(), "1:1");
    await position.click();
    const dialog = p.page.getByRole("dialog", { name: "转到行和列" });
    const input = dialog.getByRole("textbox");
    assert.equal(await input.inputValue(), "1:1");
    await input.fill("0:9");
    await input.press("Enter");
    await dialog.getByRole("alert").waitFor();
    await input.fill("22:4");
    await p.capture("go-to-line");
    await input.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await position.innerText(), "22:4");
    assert.equal(await p.editor.evaluate((el) => el === document.activeElement), true);
    await p.shell.keyboard.press("Control+g");
    assert.equal(await input.inputValue(), "22:4");
    await input.fill("+2");
    await input.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await position.innerText(), "24:1");
    await p.shell.keyboard.press("Control+g");
    await input.fill("138");
    await input.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await position.innerText(), "24:1");
    assert.equal(await p.editor.evaluate((el) => el === document.activeElement), true);
  },
);

test(
  "IDE menus accept the first navigation key, wrap over enabled commands and keep focus after Escape",
  local,
  async (t) => {
    const p = await workbench(t);
    const popup = p.page.locator("[data-slot=popover-popup]");
    const keyboard = p.shell.keyboard;
    for (const label of ["切换项目", "项目操作", "运行配置", "工作区工具", "新建"]) {
      const trigger = p.button(label);
      await trigger.focus();
      await keyboard.press("Enter");
      await popup.waitFor();
      const choices = popup.locator("button:enabled:visible");
      assert.ok((await choices.count()) > 1);
      for (const [key, expected] of [
        ["End", choices.last()],
        ["ArrowDown", choices.first()],
        ["ArrowUp", choices.last()],
        ["Home", choices.first()],
        ["ArrowDown", choices.nth(1)],
      ]) {
        await keyboard.press(key);
        assert.equal(
          await expected.evaluate((item) => document.activeElement === item),
          true,
          label + " " + key,
        );
      }
      await keyboard.press("Escape");
      await popup.waitFor({ state: "detached" });
      await p.page.waitForFunction(
        (title) => document.activeElement?.getAttribute("aria-label") === title,
        label,
        { timeout: 1200 },
      );
    }
    const dir = p.tree.locator('button[data-entry="src"]');
    for (let attempt = 0; attempt < 4; attempt++) {
      await dir.focus();
      await keyboard.press("Alt+Insert");
      await popup.waitFor();
      await keyboard.press("ArrowUp");
      assert.equal(await p.button("Python 文件").evaluate((item) => document.activeElement === item), true);
      await keyboard.press("Escape");
      await popup.waitFor({ state: "detached" });
      await p.page.waitForFunction(() => document.activeElement?.getAttribute("data-entry") === "src", null, {
        timeout: 1200,
      });
    }
  },
);
