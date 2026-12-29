//! Keeps the task island out of the shared chat canvas.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";

test(
  "chat starts with the conversation even when host quotas are available",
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
      const { ChatView } = await import("/src/components/chat/ChatView.tsx");
      useRemoteStore.setState({
        online: true,
        place: { kind: "draft", workspace: "demo", agent: "codex" },
        locale: "zh",
        overview: {
          phases: { a: "waiting_for_approval" },
          quotas: { codex: { windows: [{ label: "weekly", remaining: 31 }] } },
          workspaces: [
            {
              id: "demo",
              chats: [{ id: "a", agent: "codex", label: "Review" }],
            },
          ],
        },
      });
      flushSync(() =>
        createRoot(document.querySelector("#root")).render(
          createElement(ChatView),
        ),
      );
    });
    page.setDefaultTimeout(3000);
    await page.locator("main").waitFor();
    assert.equal(await page.locator("main > section[data-open]").count(), 0);
    assert.equal(await page.locator("canvas.composer-pet").count(), 1);
  },
);
