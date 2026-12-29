//! Exercises interrupted pet poses against a running remote-web Vite server.
import { createRequire } from "node:module";
import assert from "node:assert/strict";
import test from "node:test";

test("all five agents type on a steady keyboard and respect reduced motion", {skip: !process.env.PET_VITE_URL}, async t => {
  const browser = await createRequire(import.meta.url)("playwright").webkit.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.route("**/pet-test", route => route.fulfill({contentType:"text/html",body:'<div id="root"></div>'}));
  await page.goto(process.env.PET_VITE_URL + "/pet-test");
  const results = await page.evaluate(async () => {
    const refresh = await import("/@react-refresh");
    refresh.default.injectIntoGlobalHook(window);
    window.$RefreshReg$ = () => {};
    window.$RefreshSig$ = () => type => type;
    window.__vite_plugin_react_preamble_installed__ = true;
    const {createElement} = (await import("/node_modules/.vite/deps/react.js")).default;
    const {createRoot} = (await import("/node_modules/.vite/deps/react-dom_client.js")).default;
    const {flushSync} = (await import("/node_modules/.vite/deps/react-dom.js")).default;
    const {useRemoteStore} = await import("/src/transport/store.ts");
    const {ComposerPet} = await import("/src/components/chat/ComposerPet.tsx");
    const root = createRoot(document.querySelector("#root"));
    const tool = kind => flushSync(() => useRemoteStore.setState({
      chat: {running:true}, rows:[{key:kind, kind:"tool", tool:{kind}}]
    }));
    flushSync(() => root.render(createElement(ComposerPet, {agent:"codex"})));
    tool("search");
    const results = [];
    for (const agent of ["cursor","opencode","antigravity","codex","claude_code"]) {
      flushSync(() => root.render(createElement(ComposerPet, {agent})));
      tool("read");
      for (let i=0;i<20;i++) tool(i%2 ? "edit" : "run");
      const canvas = document.querySelector("canvas.composer-pet");
      if (!canvas) throw Error("missing animated keyboard for "+agent);
      await new Promise(resolve => setTimeout(resolve, 260));
      const first = canvas.toDataURL();
      await new Promise(resolve => setTimeout(resolve, 140));
      const pixel = canvas.getContext("2d").getImageData(96,176,1,1).data;
      results.push([agent, canvas.dataset.action, first !== canvas.toDataURL(), pixel[0]>190]);
    }
    return results;
  });
  for(const [agent,action,moved,spacebar] of results) {
    assert.equal(action,"edit",agent);
    assert.ok(moved && spacebar,agent);
  }
  await page.emulateMedia({reducedMotion:"reduce"});
  await page.waitForTimeout(150);
  const frame=()=>page.locator("canvas.composer-pet").evaluate(c=>c.toDataURL());
  const still=await frame();
  await page.waitForTimeout(200);
  assert.equal(still===await frame(),true);
});
