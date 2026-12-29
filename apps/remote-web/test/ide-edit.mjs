//! Exercises native IDE editing with an isolated file bridge.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";

test(
  "opening a file allows immediate edits and repeated saves without losing tab drafts",
  { skip: !process.env.IDE_VITE_URL },
  async (t) => {
    const browser = await createRequire(import.meta.url)(
      "playwright",
    ).webkit.launch();
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.route("**/pet-test", (route) =>
      route.fulfill({
        contentType: "text/html",
        body: '<div id="root"></div>',
      }),
    );
    await page.goto(process.env.IDE_VITE_URL + "/pet-test");
    await page.evaluate(async () => {
      const refresh = await import("/@react-refresh");
      refresh.default.injectIntoGlobalHook(window);
      window.$RefreshReg$ = () => {};
      window.$RefreshSig$ = () => (type) => type;
      window.__vite_plugin_react_preamble_installed__ = true;
      const { createElement } = (
        await import("/node_modules/.vite/deps/react.js")
      ).default;
      const { createRoot } = (
        await import("/node_modules/.vite/deps/react-dom_client.js")
      ).default;
      const { flushSync } = (
        await import("/node_modules/.vite/deps/react-dom.js")
      ).default;
      const { useRemoteStore } = await import("/src/transport/store.ts");
      history.replaceState(
        null,
        "",
        "/__byok-api__/api/remote/agent/index.html",
      );
      const host = document.createElement("iframe");
      Object.defineProperty(window, "frameElement", { value: host });
      const files = (window.files = {
        "main.rs": "fn main() {}",
        "Readme.MD": "Title",
        "a.txt": "first\r\nline",
        "b.txt": "other",
      });
      host.addEventListener("workspace-tool", (e) => {
        if (e.detail.action !== "save") return;
        const { original, text, path, resolve } = e.detail.value;
        if (files[path] !== original)
          return resolve(false, "editor file changed on disk");
        files[path] = text;
        resolve(true);
      });
      useRemoteStore.setState({
        gitStatus: {
          branch: "main",
          files: [{ path: "main.rs", status: "M" }],
        },
        locale: "zh",
        place: { kind: "session", workspace: "/project", session: "a" },
        sendCommand: async () => ({
          type: "project_files",
          entries: Object.keys(files).map((path) => ({ path, kind: "file" })),
        }),
        previewProjectFile: async (path) => ({
          bodyBase64: btoa(files[path]),
          contentType: "text/plain",
          truncated: false,
        }),
        refreshGit: async () => {},
      });
      await import("/src/index.css");
      document.querySelector("#root").style.cssText =
        "display:flex;padding-top:36px;height:100vh";
      const { ProjectIde } =
        await import("/src/components/layout/ProjectIde.tsx");
      const root = createRoot(document.querySelector("#root"));
      flushSync(() =>
        root.render(
          createElement(ProjectIde, { root: "/project", zh: true, exit() {} }),
        ),
      );
    });
    page.setDefaultTimeout(2500);
    const open = (path) =>
      page
        .locator('aside[data-files] button:visible[title="' + path + '"]')
        .first()
        .click();
    const tree = page.locator("aside[data-files]");
    await tree.getByRole("button", { name: "变更", exact: true }).click();
    assert.equal(await tree.getByText("a.txt").isVisible(), false);
    await open("main.rs");
    await page.locator(".cm-content").waitFor();
    const firstLine = await page.locator(".cm-line").first().boundingBox();
    const gutter = await page
      .locator(".cm-lineNumbers .cm-gutterElement")
      .filter({ hasText: /^1$/ })
      .last()
      .boundingBox();
    assert.ok(
      Math.abs(firstLine.y - gutter.y) < 1,
      "line numbers align with source",
    );
    await page.keyboard.press("ArrowRight");
    await page.locator("footer").filter({ hasText: "Ln 1, Col 2" }).waitFor();
    assert.match(await page.locator("footer").innerText(), /Rust/);
    await tree.getByRole("button", { name: "搜索", exact: true }).click();
    await tree.getByRole("searchbox").fill("Readme");
    await open("Readme.MD");
    await tree.getByRole("button", { name: "文件", exact: true }).click();
    await page.locator(".cm-content").waitFor();
    assert.equal(
      await page.getByRole("button", { name: "保存", exact: true }).count(),
      0,
    );
    await page.keyboard.insertText("# ");
    await page.getByRole("button", { name: "预览 Markdown" }).click();
    await page.getByRole("heading", { name: "Title" }).waitFor();
    assert.equal(await page.evaluate(() => files["Readme.MD"]), "Title");
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+s" : "Control+s",
    );
    await page.waitForFunction(() => files["Readme.MD"] === "# Title");
    await page.getByRole("button", { name: "显示源码" }).click();
    assert.match(await page.locator(".cm-content").innerText(), /# Title/);
    await open("a.txt");
    const editor = page.locator(".cm-content");
    await editor.waitFor();
    await page.keyboard.insertText("A");
    await open("b.txt");
    await open("a.txt");
    assert.match(await editor.innerText(), /Afirst/);
    for (const text of ["B", "C"]) {
      await page.keyboard.insertText(text);
      await page.keyboard.press(
        process.platform === "darwin" ? "Meta+s" : "Control+s",
      );
      await page.waitForFunction(
        (t) => window.files["a.txt"].includes(t),
        text,
      );
      assert.ok(await editor.isVisible());
    }
    assert.equal(await page.evaluate(() => files["a.txt"]), "ABCfirst\r\nline");
    await page.evaluate(() => (files["a.txt"] = "external"));
    await page.keyboard.insertText("D");
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+s" : "Control+s",
    );
    await page.locator("[role=alert]").first().waitFor();
    assert.equal(await page.evaluate(() => files["a.txt"]), "external");
    assert.match(await editor.innerText(), /ABCDfirst/);
  },
);
