//! Mounts the desktop Agent iframe against a Vite server with an isolated store.
import { createRequire } from "node:module";
import assert from "node:assert/strict";

export async function hostPage(t) {
  const playwright = createRequire(import.meta.url)("playwright");
  const browser = await playwright[process.env.ENGINE ?? "webkit"].launch();
  t.after(() => browser.close());
  const shell = await browser.newPage({ viewport: { width: 1080, height: 720 } });
  shell.setDefaultTimeout(5000);
  const errors = [];
  shell.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await shell.route("**/ide-host", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<iframe src="/__byok-api__/api/remote/agent/index.html" style="position:fixed;inset:0;border:0;width:100%;height:100%"></iframe>',
    }),
  );
  await shell.route("**/__byok-api__/api/remote/agent/index.html", (route) =>
    route.fulfill({
      contentType: "text/html",
      // The embedded desktop page rejects data-URL images, including editor decorations.
      headers: { "Content-Security-Policy": "img-src 'self' blob: https:;" },
      body: '<div id="root"></div>',
    }),
  );
  await shell.goto(process.env.IDE_VITE_URL + "/ide-host");
  const page = shell.frames()[1];

  await page.evaluate(async () => {
    const refresh = await import("/@react-refresh");
    refresh.default.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => (type) => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const { createElement } = (await import("/node_modules/.vite/deps/react.js")).default;
    const { createRoot } = (await import("/node_modules/.vite/deps/react-dom_client.js")).default;
    const { flushSync } = (await import("/node_modules/.vite/deps/react-dom.js")).default;
    const { useRemoteStore } = await import("/src/transport/store.ts");
    const host = window.frameElement;
    host.setAttribute("data-native-tools", "");

    window.ideTest = { createElement, createRoot, flushSync, useRemoteStore, host };
  });
  return { page, shell };
}
