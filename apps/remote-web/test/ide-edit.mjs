//! Exercises native IDE editing with an isolated file bridge.
import { hostPage } from "./ide-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";

test(
  "opening a file allows immediate edits and repeated saves without losing tab drafts",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell } = await hostPage(t);
    await page.evaluate(async () => {
      const { createElement, createRoot, flushSync, useRemoteStore, host } = window.ideTest;
      const files = (window.files = {
        "main.rs": "fn main() {}",
        "Readme.MD": "Title",
        "a.txt": "first\r\nline",
        "b.txt": "other",
      });
      host.addEventListener("workspace-tool", (e) => {
        if (e.detail.action === "create") {
          const { folder, name, resolve } = e.detail.value;
          const path = folder ? folder + "/" + name : name;
          if (path in files) return resolve(false, "already exists");
          files[path] = "";
          return resolve(true);
        }
        if (e.detail.action !== "save") return;
        const { original, text, path, resolve } = e.detail.value;
        if (files[path] !== original) return resolve(false, "editor file changed on disk");
        files[path] = text;
        resolve(true);
      });
      window.commands = [];
      const workspaces = ["/project", "/other"].map((id) => ({
        id,
        chats: [{ id: id + ":a", agent: "codex", label: id }],
      }));
      const gitStatus = {
        isRepo: true,
        branch: "main",
        files: [
          { path: "main.rs", status: "M" },
          { path: "b.txt", status: "?" },
        ],
      };
      useRemoteStore.setState({
        overview: { type: "overview", reachable: true, workspaces },
        gitStatus,
        online: true,
        locale: "zh",
        place: { kind: "session", workspace: "/project", session: "/project:a" },
        sendCommand: async (command) => {
          window.commands.push(command);
          if (command.type === "git_status") return { type: "git_status", status: gitStatus };
          if (command.type === "git_commit") return { type: "git_commit", hash: "a1b2c3" };
          if (command.type === "git_diff")
            return { type: "git_diff", diff: "@@ -1 +1 @@\n-fn old() {}\n+fn main() {}\n" };
          if (command.type === "git_pull_requests")
            return {
              type: "git_pull_requests",
              repo: "org/project",
              items: [
                {
                  number: 42,
                  title: "Fix tabs",
                  author: "tester",
                  labels: ["bug"],
                  state: "OPEN",
                  review: "APPROVED",
                  draft: false,
                },
                { number: 43, title: "New feature", author: "dev", labels: [], state: "OPEN", draft: false },
              ],
            };
          return {
            type: "project_files",
            entries: Object.keys(files)
              .filter((path) => !command.query || path.includes(command.query))
              .map((path) => ({ path, kind: "file" })),
          };
        },
        previewProjectFile: async (path) => ({
          bodyBase64: btoa(files[path]),
          contentType: "text/plain",
          truncated: false,
        }),
        refreshGit: async () => {},
      });
      await import("/src/index.css");
      document.querySelector("#root").style.cssText = "position:relative;display:flex;height:100vh";
      document.querySelector("#root").classList.add("ide-window");
      const { ProjectIde } = await import("/src/components/layout/ProjectIde.tsx");
      const root = createRoot(document.querySelector("#root"));
      function Ide() {
        const project = useRemoteStore((s) => s.place.workspace);
        return createElement(ProjectIde, { root: project, zh: true, exit() {} });
      }
      flushSync(() => root.render(createElement(Ide)));
      window.previewInBrowser = () => {
        host.removeAttribute("data-native-tools");
        flushSync(() => root.render(createElement(Ide, { key: "browser" })));
      };
    });
    shell.setDefaultTimeout(5000);
    const open = (path) =>
      page
        .locator('aside[data-files] button:visible[title="' + path + '"]')
        .first()
        .click();
    const tree = page.locator("aside[data-files]");
    const tool = (name) =>
      page.getByRole("navigation", { name: "工具窗口" }).getByRole("button", { name, exact: true });
    await tool("提交").click();
    assert.equal(await tree.getByText("a.txt").isVisible(), false);
    await tree.getByRole("textbox", { name: "提交消息" }).fill("only this file");
    const commit = tree.getByRole("button", { name: "提交", exact: true });
    assert.equal(await commit.isDisabled(), true);
    await tree.getByRole("checkbox", { name: "main.rs" }).check();
    if (process.env.QUERYONE_IDE_SHOTS)
      await shell.screenshot({ path: process.env.QUERYONE_IDE_SHOTS + "/commit.png" });
    await commit.click();
    await page.waitForFunction(() => window.commands.some((command) => command.type === "git_commit"));
    assert.deepEqual(
      await page.evaluate(() => window.commands.find((command) => command.type === "git_commit").paths),
      ["main.rs"],
    );
    await tool("拉取请求").click();
    await tree.getByText("Fix tabs").waitFor();
    if (process.env.QUERYONE_IDE_SHOTS)
      await shell.screenshot({ path: process.env.QUERYONE_IDE_SHOTS + "/pull-requests.png" });
    await tree.getByRole("searchbox").fill("43");
    assert.equal(await tree.getByText("Fix tabs").isVisible(), false);
    await tree.getByText("New feature").waitFor();
    await tree.getByRole("searchbox").fill("unmatched");
    await tree.getByText("清除筛选器").click();
    await tree.getByText("Fix tabs").waitFor();
    await tool("项目").click();
    await tool("项目").click();
    assert.equal(await tree.isVisible(), false);
    await tool("项目").click();
    const toggleChat = page.getByRole("button", { name: "对话栏", exact: true });
    await shell.setViewportSize({ width: 900, height: 620 });
    await tree.waitFor({ state: "hidden" });
    assert.ok((await page.locator(".ide-workbench").boundingBox()).width >= 480);
    await toggleChat.click();
    await tree.waitFor();
    await shell.setViewportSize({ width: 1350, height: 750 });
    await toggleChat.click();
    await tree.waitFor();
    await toggleChat.click();
    await shell.keyboard.press("Shift");
    await shell.keyboard.press("Shift");
    const everywhere = page.getByRole("dialog", { name: "随处搜索" });
    await everywhere.getByRole("searchbox").fill("拉取请求");
    await everywhere.getByRole("option", { name: /拉取请求/ }).waitFor();
    await shell.keyboard.press("Escape");
    await tree.getByRole("button", { name: "新建", exact: true }).click();
    await page.getByRole("button", { name: "新建文件", exact: true }).click();
    const create = tree.locator('[data-inline-entry="file"]');
    await create.waitFor();
    assert.equal(await page.getByRole("dialog", { name: "新建文件" }).count(), 0);
    await create.getByRole("textbox").fill("main.rs");
    await shell.keyboard.press("Enter");
    await create.getByRole("alert").waitFor();
    assert.equal(await page.evaluate(() => files["main.rs"]), "fn main() {}");
    await create.getByRole("textbox").fill("app.py");
    assert.equal(await create.getByRole("alert").count(), 0);
    await shell.keyboard.press("Enter");
    await page.getByRole("tab", { name: "app.py" }).waitFor();
    await tree.getByText("app.py", { exact: true }).waitFor();
    await page.locator(".cm-content").waitFor();
    await shell.keyboard.insertText("print(42)");
    await shell.keyboard.press("Control+s");
    await page.waitForFunction(() => files["app.py"] === "print(42)");
    await open("main.rs");
    await page.locator(".cm-content").waitFor();
    await page.locator(".cm-line.ide-line-modified").waitFor();
    await shell.setViewportSize({ width: 900, height: 620 });
    const stripe = await page.locator(".ide-overview i").first().boundingBox();
    const viewport = await page.locator(".ide-editor .cm-scroller").boundingBox();
    const line = await page.locator(".ide-line-modified").boundingBox();
    assert.equal(stripe.width, 2, "Git and inspection marks must be easy to distinguish on the overview");
    assert.ok(stripe.height <= 6, "a single changed line uses a short tick in the overview");
    assert.ok(
      stripe.height <= line.height + 1,
      "one changed line cannot fill an empty viewport with a marker",
    );
    assert.ok(
      viewport.x + viewport.width <= stripe.x,
      "Git marks must leave the full code viewport readable",
    );
    await shell.setViewportSize({ width: 1350, height: 750 });
    await shell.keyboard.press("Control+f");
    await page.locator(".cm-search").waitFor();
    await shell.keyboard.press("Escape");
    const firstLine = await page.locator(".cm-line").first().boundingBox();
    const gutter = await page
      .locator(".cm-lineNumbers .cm-gutterElement")
      .filter({ hasText: /^1$/ })
      .last()
      .boundingBox();
    assert.ok(Math.abs(firstLine.y - gutter.y) < 1, "line numbers align with source");
    await shell.keyboard.press("ArrowRight");
    await page.locator("footer").filter({ hasText: "1:2" }).waitFor();
    assert.match(await page.locator("footer").innerText(), /Rust/);
    await tool("提交").click();
    await tree.getByRole("button", { name: "显示差异" }).click();
    const diffTab = page.getByRole("tab", { name: "更改", exact: true });
    await diffTab.waitFor();
    await shell.keyboard.press("Control+w");
    assert.equal(await diffTab.count(), 0, "close the active diff, leaving the source tab behind it open");
    assert.equal(await page.getByRole("tab", { name: "main.rs", selected: true }).count(), 1);
    await tool("项目").click();
    await shell.keyboard.press("Control+Shift+n");
    const finder = page.getByRole("dialog", { name: "转到文件" });
    await finder.getByRole("searchbox").fill("Readme");
    await finder.getByText("Readme.MD", { exact: true }).waitFor();
    await shell.keyboard.press("Enter");
    await page.locator(".cm-content").waitFor();
    assert.equal(await page.getByRole("button", { name: "保存", exact: true }).count(), 0);
    await shell.keyboard.insertText("# ");
    await page.getByRole("button", { name: "预览 Markdown" }).click();
    await page.getByRole("heading", { name: "Title" }).waitFor();
    assert.equal(await page.evaluate(() => files["Readme.MD"]), "Title");
    await shell.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
    await page.waitForFunction(() => files["Readme.MD"] === "# Title");
    await page.getByRole("button", { name: "显示源码" }).click();
    assert.match(await page.locator(".cm-content").innerText(), /# Title/);
    await open("a.txt");
    const editor = page.locator(".cm-content");
    await editor.waitFor();
    await shell.setViewportSize({ width: 680, height: 620 });
    const strip = page.locator(".ide-tabs");
    await page.waitForFunction(() => document.querySelector(".ide-tabs").scrollLeft > 0);
    const offset = await strip.evaluate((el) => el.scrollLeft);
    await strip.dispatchEvent("wheel", { deltaY: -100 });
    assert.ok(
      (await strip.evaluate((el) => el.scrollLeft)) < offset,
      "the wheel reveals earlier tabs without switching files",
    );
    await shell.setViewportSize({ width: 1350, height: 750 });
    await shell.keyboard.insertText("A");
    shell.once("dialog", (dialog) => dialog.dismiss());
    await page.getByRole("button", { name: "关闭 a.txt", exact: true }).click();
    assert.match(await editor.innerText(), /Afirst/);
    const switchProject = async (name) => {
      await page.getByRole("button", { name: "切换项目", exact: true }).click();
      await page.locator('.ide-project-menu button[title="/' + name + '"]').click();
    };
    await switchProject("other");
    assert.equal(await page.getByRole("tab", { name: "a.txt" }).count(), 0);
    await open("a.txt");
    await page.locator(".cm-content").waitFor();
    assert.equal(await editor.innerText(), "first\nline");
    await switchProject("project");
    await page.locator(".cm-content").waitFor();
    assert.match(await editor.innerText(), /Afirst/);
    await open("b.txt");
    await shell.keyboard.insertText("unsaved ");
    await tool("提交").click();
    await tree.getByRole("checkbox", { name: "b.txt" }).check();
    await tree.getByRole("textbox", { name: "提交消息" }).fill("do not commit stale disk contents");
    assert.ok(await commit.isDisabled(), "save the selected file before committing it");
    await tool("项目").click();
    await shell.keyboard.press("Control+s");
    assert.equal(
      await page.evaluate(() => files["b.txt"]),
      "unsaved other",
      "save the selected editor with the project rail focused",
    );
    await page.getByRole("tab", { name: "main.rs" }).click({ button: "middle" });
    assert.equal(
      await page.getByRole("tab", { name: "main.rs" }).count(),
      0,
      "middle-click closes just that tab",
    );
    assert.equal(await page.getByRole("tab", { name: "b.txt", selected: true }).count(), 1);
    await shell.keyboard.press("Control+e");
    const recent = page.getByRole("dialog", { name: "最近的文件" });
    await recent.getByText("a.txt", { exact: true }).waitFor();
    await recent.locator("input:focus").waitFor();
    await shell.keyboard.press("Enter");
    await editor.filter({ hasText: "Afirst" }).waitFor();
    for (const text of ["B", "C"]) {
      await shell.keyboard.insertText(text);
      await shell.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
      await page.waitForFunction((t) => window.files["a.txt"].includes(t), text);
      assert.ok(await editor.isVisible());
    }
    assert.equal(await page.evaluate(() => files["a.txt"]), "ABCfirst\r\nline");
    await page.evaluate(() => (files["a.txt"] = "external"));
    await shell.keyboard.insertText("D");
    await shell.keyboard.press(process.platform === "darwin" ? "Meta+s" : "Control+s");
    await page.locator("[role=alert]").first().waitFor();
    assert.equal(await page.evaluate(() => files["a.txt"]), "external");
    assert.match(await editor.innerText(), /ABCDfirst/);
    await page.evaluate(() => window.previewInBrowser());
    await open("main.rs");
    await editor.waitFor();
    assert.equal(await editor.getAttribute("contenteditable"), "false");
    assert.equal(await tree.getByRole("button", { name: "新建", exact: true }).count(), 0);
    await page.locator("footer").getByText("只读").waitFor();
  },
);

// The synthetic disk is separate from the editor, including when a native operation fails.
async function explorer(t) {
  const { page, shell } = await hostPage(t);
  await page.evaluate(async () => {
    const { createElement, createRoot, flushSync, useRemoteStore, host } = window.ideTest;
    const root = "E:\\work\\demo";
    const files = (window.files = {
      src: null,
      "src/file.txt": "body",
      "src/other.txt": "second",
      "src-2.txt": "keep",
    });
    window.copied = [];
    window.actions = [];
    host.addEventListener("workspace-tool", ({ detail: { action, value } }) => {
      if (!value?.resolve) return;
      const { path, name, folder, text, directory, resolve } = value;
      window.actions.push(action);
      if (action === "copy-path") {
        window.copied.push(text);
        return resolve(!window.denyCopy);
      }
      if (value.root !== root) throw Error("wrong workspace");
      if (action === "save") {
        const finish = () => {
          if (files[path] !== value.original) return resolve(false);
          files[path] = text;
          return resolve(true);
        };
        if (window.holdSave) {
          window.finishSave = finish;
          return;
        }
        return finish();
      }
      if (action === "create") {
        const dest = [folder, name].filter(Boolean).join("/");
        if (dest in files) return resolve(false, "project entry already exists");
        files[dest] = directory ? null : (text ?? "");
        return resolve(true);
      }
      if (!(path in files) || directory !== (files[path] === null)) return resolve(false);
      const dest = path.slice(0, path.lastIndexOf("/") + 1) + name;
      if (action === "rename" && dest in files) return resolve(false, "project entry already exists");
      if (action === "delete" && window.denyTrash) return resolve(false, "trash unavailable");
      for (const file of Object.keys(files)) {
        if (file !== path && !file.startsWith(path + "/")) continue;
        if (action === "rename") files[dest + file.slice(path.length)] = files[file];
        delete files[file];
      }
      resolve(true);
    });
    useRemoteStore.setState({
      online: true,
      locale: "zh",
      overview: { type: "overview", reachable: true, workspaces: [{ id: root, chats: [] }] },
      place: { kind: "draft", workspace: root },
      sendCommand: async ({ type, directory = "" }) => ({
        type,
        entries: Object.keys(files)
          .filter((path) => path.split("/").slice(0, -1).join("/") === directory)
          .map((path) => ({ path, kind: files[path] === null ? "directory" : "file" })),
      }),
      previewProjectFile: async (path) => ({ bodyBase64: btoa(files[path]), contentType: "text/plain" }),
      refreshGit: async () => {},
    });
    await import("/src/index.css");
    document.querySelector("#root").style.cssText = "position:relative;display:flex;height:100vh";
    document.querySelector("#root").classList.add("ide-window");
    const { ProjectIde } = await import("/src/components/layout/ProjectIde.tsx");
    const app = createRoot(document.querySelector("#root"));
    const mount = (key) =>
      flushSync(() => app.render(createElement(ProjectIde, { root, zh: true, key, exit() {} })));
    mount("desktop");
    window.readOnly = () => {
      host.removeAttribute("data-native-tools");
      mount("web");
    };
  });
  const tree = page.locator(".ide-tree");
  const row = (path) => tree.locator('button[title="' + path + '"]');
  const menu = page.getByRole("menu");
  const action = (name) => menu.getByRole("menuitem", { name: new RegExp("^" + name + "(?:…| |$)") });
  const dialog = page.getByRole("dialog");
  const right = (path) => row(path).click({ button: "right" });
  const enter = async (name) => {
    await dialog.getByRole("textbox").fill(name);
    await shell.keyboard.press("Enter");
  };
  return { page, shell, tree, row, menu, action, dialog, right, enter };
}

test(
  "Python file chooser keeps the editor sharp and creates the selected template in the target folder",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell, row, action, right, dialog, enter } = await explorer(t);
    await row("src").click();
    await right("src");
    await action("新建文件").waitFor();
    assert.equal(await action("Python 文件").count(), 1);
    await action("Python 文件").click();
    await dialog.getByText("新建 Python 文件", { exact: true }).waitFor();
    const name = dialog.getByRole("textbox", { name: "名称" });
    await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "名称");
    const options = dialog.getByRole("option");
    assert.deepEqual(await options.allTextContents(), ["Python 文件", "Python 单元测试", "Python 存根"]);
    const { x, y, width, height } = await dialog.boundingBox();
    assert.deepEqual([width, height], [343, 156]);
    assert.ok(Math.abs(x + width / 2 - 540) < 10 && Math.abs(y + height / 2 - 360) < 22);
    assert.equal((await options.first().boundingBox()).height, 24);
    assert.equal(await dialog.evaluate((el) => getComputedStyle(el).borderRadius), "8px");
    assert.equal(
      await page.locator(".dialog-backdrop").evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgba(0, 0, 0, 0)",
    );
    await name.fill("test_math.py");
    await shell.keyboard.press("ArrowDown");
    assert.equal(await options.nth(1).getAttribute("aria-selected"), "true");
    await shell.keyboard.press("Enter");
    await row("src/test_math.py").waitFor();
    assert.match(await page.evaluate(() => files["src/test_math.py"]), /unittest[\s\S]+def test_/);
    await right("src");
    await action("Python 文件").click();
    await options.last().click();
    await enter("types");
    await row("src/types.pyi").waitFor();
    await page.getByRole("button", { name: "新建", exact: true }).click();
    await page.getByRole("button", { name: "Python 文件", exact: true }).click();
    await enter("test_math");
    await dialog.getByRole("alert").filter({ hasText: "已存在" }).waitFor();
    await name.fill("unused");
    await shell.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => "src/unused.py" in files), false);
    assert.match(await page.evaluate(() => files["src/test_math.py"]), /unittest/);
  },
);

test(
  "creating in a collapsed or open folder keeps typing in the name field and Escape returns to the folder",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell, tree, row, action, right } = await explorer(t);
    assert.equal(await row("src").getAttribute("aria-expanded"), "false");
    const field = tree.getByRole("textbox", { name: "文件夹名" });
    for (const method of ["collapsed", "open", "shortcut"]) {
      if (method === "shortcut") {
        await shell.keyboard.press("Alt+Insert");
        await page.getByRole("button", { name: "新建文件夹", exact: true }).click();
      } else {
        await right("src");
        await action("新建文件夹").click();
      }
      await field.waitFor();
      await page.locator(".ide-tree-menu, .ide-new-menu").waitFor({ state: "detached" });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      await shell.keyboard.insertText("discard");
      assert.equal(await field.inputValue(), "discard", method);
      await shell.keyboard.press("Escape");
      await field.waitFor({ state: "hidden" });
      await page.waitForFunction(() => document.activeElement?.getAttribute("data-entry") === "src");
      assert.equal(await row("src").getAttribute("aria-current"), "true");
    }
    assert.equal(await page.evaluate(() => "src/discard" in files), false);
  },
);

test(
  "project context menu creates siblings or children without opening the clicked file and copies both paths",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell, tree, row, menu, action, right } = await explorer(t);
    const inline = (kind) => tree.locator('[data-inline-entry="' + kind + '"] input');
    await row("src").click();
    await right("src/file.txt");
    await menu.waitFor();
    assert.equal(await page.getByRole("tab").count(), 0);
    for (const label of ["新建文件", "新建文件夹", "复制路径", "复制相对路径", "重命名", "删除"])
      assert.equal(await action(label).count(), 1, label);
    await action("复制路径").click();
    await right("src/file.txt");
    await action("复制相对路径").click();
    assert.deepEqual(await page.evaluate(() => copied), ["E:\\work\\demo\\src\\file.txt", "src\\file.txt"]);
    await right("src/file.txt");
    await action("新建文件").click();
    await inline("file").fill("fresh.md");
    await shell.keyboard.press("Enter");
    await row("src/fresh.md").waitFor();
    await page.getByRole("tab", { name: "fresh.md", selected: true }).waitFor();
    await right("src");
    await action("新建文件夹").click();
    await inline("directory").fill("empty");
    await shell.keyboard.press("Enter");
    await row("src/empty").waitFor();
    await tree.locator("button").first().click({ button: "right" });
    await menu.waitFor();
    assert.equal((await action("删除").count()) + (await action("重命名").count()), 0);
    await shell.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await page.evaluate(() => window.readOnly());
    await right("src");
    assert.equal(await menu.count(), 0);
  },
);

test(
  "context rename keeps dirty drafts, changes save targets and removes deleted descendants only on success",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell, row, action, right, dialog, enter } = await explorer(t);
    await row("src-2.txt").click();
    const editor = page.locator(".cm-content");
    await editor.filter({ hasText: "keep" }).waitFor();
    await row("src").click();
    await row("src/file.txt").click();
    await editor.filter({ hasText: "body" }).waitFor();
    await shell.keyboard.insertText("edited ");
    await right("src/file.txt");
    await action("重命名").click();
    await enter("other.txt");
    await dialog.getByRole("alert").filter({ hasText: "已存在" }).waitFor();
    assert.equal(await editor.innerText(), "edited body");
    await enter("new.ts");
    await row("src/new.ts").waitFor();
    await page.getByRole("tab", { name: "new.ts", selected: true }).waitFor();
    await row("src").focus();
    await shell.keyboard.press("F2");
    await enter("renamed");
    await row("renamed/new.ts").waitFor();
    assert.equal(await editor.innerText(), "edited body");
    await editor.focus();
    await shell.keyboard.press("Control+s");
    await page.waitForFunction(() => window.files["renamed/new.ts"] === "edited body");
    await shell.keyboard.insertText("again ");
    await row("renamed").focus();
    await shell.keyboard.press("Delete");
    await dialog.getByText(/未保存/).waitFor();
    await dialog.getByRole("button", { name: "取消" }).click();
    assert.equal(await page.evaluate(() => actions.includes("delete")), false);
    await page.evaluate(() => (window.denyTrash = true));
    await right("renamed");
    await action("删除").click();
    const remove = dialog.getByRole("button", { name: "移到回收站" });
    await remove.click();
    await dialog.getByRole("alert").waitFor();
    assert.match(await editor.innerText(), /again/);
    await page.evaluate(() => (window.denyTrash = false));
    await remove.click();
    await row("renamed").waitFor({ state: "detached" });
    await editor.filter({ hasText: "keep" }).waitFor();
    assert.equal(await page.getByRole("tab", { name: "new.ts" }).count(), 0);
    assert.deepEqual(await page.evaluate(() => files), { "src-2.txt": "keep" });
  },
);

test(
  "tree copy shortcuts use the focused row, clipboard failures are visible and the menu stays within the window",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell, tree, row, menu, action } = await explorer(t);
    await row("src").click();
    await row("src/other.txt").focus();
    await shell.keyboard.press("Shift+Alt+c");
    await shell.keyboard.press("Control+k");
    await shell.keyboard.press("Control+Shift+c");
    assert.deepEqual(await page.evaluate(() => copied), ["E:\\work\\demo\\src\\other.txt", "src\\other.txt"]);
    const box = await tree.boundingBox();
    await tree.click({ button: "right", position: { x: 12, y: box.height - 3 } });
    await menu.waitFor();
    const bounds = await menu.boundingBox();
    assert.ok(bounds.y > 0 && bounds.y + bounds.height <= 720);
    await page.evaluate(() => (window.denyCopy = true));
    await action("复制路径").click();
    await page.getByRole("alert").filter({ hasText: "复制失败" }).waitFor();
    await row("src").click();
    assert.equal(await menu.count(), 0);
  },
);

test(
  "renaming deep in a long project keeps the row in view, supports the next keyboard action and preserves the extension",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell, tree, row, right, action, dialog, enter } = await explorer(t);
    await page.evaluate(() => {
      for (let i = 100; i < 180; i++) files["src/long-" + i + ".ts"] = "data";
    });
    await row("src").click();
    await right("src/long-168.ts");
    const before = await tree.evaluate((el) => el.scrollTop);
    assert.ok(before > 400);
    await action("重命名").click();
    const name = dialog.getByRole("textbox");
    await dialog.locator("input:focus").waitFor();
    assert.deepEqual(await name.evaluate((el) => [el.selectionStart, el.selectionEnd]), [0, 8]);
    await shell.keyboard.insertText("long-168-renamed");
    await shell.keyboard.press("Enter");
    const changed = row("src/long-168-renamed.ts");
    await changed.waitFor();
    const after = await tree.evaluate((el) => el.scrollTop);
    assert.ok(Math.abs(before - after) < 30, "tree scrolled from " + before + " to " + after);
    assert.equal(await changed.evaluate((el) => el === document.activeElement), true);
    await shell.keyboard.press("F2");
    await name.waitFor();
    await shell.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await changed.evaluate((el) => el === document.activeElement), true);
  },
);

test(
  "a second right-click targets the new file, and an in-flight save holds its parent rename until completion",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const { page, shell, row, action, menu, dialog, right } = await explorer(t);
    await row("src").click();
    await right("src/other.txt");
    await menu.waitFor();
    const box = await row("src/file.txt").boundingBox();
    await shell.mouse.click(box.x + 25, box.y + box.height / 2, { button: "right" });
    await action("复制相对路径").click();
    assert.deepEqual(await page.evaluate(() => copied), ["src\\file.txt"]);
    await page.evaluate(() => (window.holdSave = true));
    await row("src/file.txt").click();
    const editor = page.locator(".cm-content");
    await editor.filter({ hasText: "body" }).waitFor();
    await shell.keyboard.insertText("new ");
    await shell.keyboard.press("Control+s");
    await page.waitForFunction(() => !!window.finishSave);
    await right("src");
    await action("重命名").click();
    await dialog.getByRole("textbox").fill("newdir");
    const apply = dialog.getByRole("button", { name: "重命名" });
    assert.equal(await apply.isDisabled(), true);
    await shell.keyboard.press("Enter");
    assert.equal(await page.evaluate(() => actions.includes("rename")), false);
    await page.evaluate(() => window.finishSave());
    await apply.click();
    await row("newdir/file.txt").waitFor();
    assert.equal(await page.evaluate(() => files["newdir/file.txt"]), "new body");
    await editor.focus();
    await shell.keyboard.press("Control+z");
    assert.equal(await editor.innerText(), "body");
  },
);
