//! Exercises the Agent frame's title bar controls at native desktop sizes.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { fileURLToPath } from "node:url";

const base = process.env.QUERYONE_TEST_CONSOLE;

async function workspace(t, platform) {
  const engine = platform === "windows" ? "chromium" : "webkit";
  const browser = await createRequire(import.meta.url)("playwright")[engine].launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    locale: "zh-CN",
    userAgent: platform === "windows" ? "Windows NT 10.0" : "Macintosh; Mac OS X",
    viewport: { width: 900, height: 620 },
  });
  page.setDefaultTimeout(5000);
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      invoke: async () => false,
      transformCallback: () => 1,
    };
  });
  await page.route("**/__byok-api__/**", (route) => {
    const path = new URL(route.request().url()).pathname.split("/__byok-api__/")[1];
    if (path.startsWith("api/remote/agent/index.html")) {
      // The embedded React application portals these controls into its host.
      return route.fulfill({ contentType: "text/html", body: `<script>
        const host = window.frameElement.ownerDocument;
        host.querySelector("[data-agent-actions]").innerHTML =
          "<div><button>≡</button><button>+</button></div>";
        host.querySelector("[data-agent-switch]").innerHTML = "<button>Open IDE</button>";
      </script>` });
    }
    if (path.startsWith("api/")) return route.fulfill({ json: [] });
    return route.fulfill({ path: fileURLToPath(new URL("../dist/" + (path || "index.html"), import.meta.url)) });
  });
  await page.goto(base + "/__byok-api__/#/remote/agent");
  await page.locator("[data-agent-switch] button").waitFor();
  return page;
}

test("Windows Agent actions clear the wordmark and leave native controls reachable in IDE mode", { skip: !base }, async (t) => {
  const page = await workspace(t, "windows");
  const brand = page.locator('[aria-label="QueryOne-Byok"]');
  const actions = page.locator("[data-agent-actions] button");
  const switcher = page.locator("[data-agent-switch] button");
  const windowButtons = page.locator("header button:not([data-agent-actions] button, [data-agent-switch] button)");
  assert.equal(await windowButtons.count(), 3);
  for (const [width, height] of [[900, 620], [1080, 720]]) {
    await page.setViewportSize({ width, height });
    const logo = await brand.boundingBox();
    const side = await actions.first().boundingBox();
    const compose = await actions.last().boundingBox();
    const ide = await switcher.boundingBox();
    const minimize = await windowButtons.first().boundingBox();
    assert.ok(side.x >= logo.x + logo.width + 8, "workspace buttons cover the QueryOne byok wordmark");
    assert.ok(ide.x - compose.x - compose.width > 100, "reserve space to drag the window");
    assert.ok(await page.evaluate(() =>
      document.elementFromPoint(innerWidth / 2, 16)?.hasAttribute("data-tauri-drag-region"),
    ), "the empty title bar remains draggable");
    assert.ok(ide.x + ide.width + 8 <= minimize.x);
    for (const button of await page.locator("header button").all()) {
      await button.click({ trial: true });
    }
  }
  // Simulate a font with wider glyphs so a second fixed offset cannot pass.
  await brand.evaluate((el) => { el.style.width = "210px"; });
  const wider = await brand.boundingBox();
  assert.ok((await actions.first().boundingBox()).x >= wider.x + wider.width + 8);
  await page.locator("iframe").evaluate((frame) => frame.setAttribute("data-ide", ""));
  assert.equal(await brand.isVisible(), true, "IDE keeps the desktop wordmark and byok badge");
  assert.deepEqual(await brand.boundingBox(), wider);
  assert.equal(await actions.first().isVisible(), false);
  assert.equal(await switcher.isVisible(), false);
  assert.equal(await windowButtons.count(), 3);
  const close = await windowButtons.last().boundingBox();
  assert.ok(close.x + close.width >= 1079, "IDE mode must keep window buttons on the right");
});

test("macOS Agent actions leave room for native traffic lights", { skip: !base }, async (t) => {
  const page = await workspace(t, "macos");
  const actions = page.locator("[data-agent-actions] button").first();
  assert.ok((await actions.boundingBox()).x >= 80);
  await actions.click({ trial: true });
  await page.locator("iframe").evaluate((frame) => frame.setAttribute("data-ide", ""));
  assert.equal(await page.evaluate(() => document.elementFromPoint(375, 20)?.tagName),
    "IFRAME", "the project switcher clears native traffic lights and remains clickable with a long title");
  assert.ok(await page.evaluate(() => document.elementFromPoint(innerWidth / 2, 20)?.hasAttribute("data-tauri-drag-region")));
});
