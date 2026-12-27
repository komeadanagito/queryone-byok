//! Exercises the desktop shell against an isolated connection snapshot.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const base = process.env.QUERYONE_TEST_CONSOLE;
test(
  "returning from Agent restores the highlight and refresh never opens a window and live registration updates immediately",
  { skip: !base },
  async (t) => {
    const browser = await require("playwright").webkit.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({ locale: "zh-CN" });
    page.setDefaultTimeout(5000);
    let calls = 0;
    let reads = 0;
    await page.addInitScript(() => {
      window.EventSource = class {
        constructor(url) {
          if (String(url).endsWith("/remote/grok-build/events"))
            window.grokEvents = this;
        }
        close() {}
      };
    });
    const snapshot = await (
      await page.request.get(base + "/__byok-api__/api/remote")
    ).json();
    snapshot.cursor = false;
    await page.route("**/__byok-api__/**", async (route) => {
      const path = new URL(route.request().url()).pathname.split(
        "/__byok-api__/",
      )[1];
      if (path === "api/remote") {
        reads++;
        return route.fulfill({ json: snapshot });
      }
      if (path === "api/remote/grok-build/open") {
        assert.equal(route.request().method(), "POST");
        calls++;
        await new Promise((resolve) => setTimeout(resolve, 350));
        setTimeout(() => {
          snapshot.cursor = true;
        }, 850);
        return route.fulfill({ json: snapshot });
      }
      if (path.startsWith("api/remote/agent/"))
        return route.fulfill({ body: "" });
      if (path.startsWith("api/")) return route.continue();
      if (!path || path === "index.html" || path.startsWith("assets/"))
        return route.fulfill({
          path: new URL("../dist/" + (path || "index.html"), import.meta.url)
            .pathname,
        });
      return route.continue();
    });
    await page.goto(base + "/__byok-api__/#/remote");
    await page.getByText("进入 Agent", { exact: true }).click();
    const delayed = await page.addStyleTag({
      content: 'nav a[aria-current="page"] { display:none !important; }',
    });
    await page.getByText("返回", { exact: true }).click();
    await page.getByText("未连接", { exact: true }).first().waitFor();
    const initialReads = reads;
    await page.waitForTimeout(150);
    await delayed.evaluate((el) => el.remove());
    await page.waitForTimeout(650);
    assert.ok(
      await page
        .locator("nav")
        .first()
        .evaluate((nav) => {
          const active = nav
            .querySelector('a[aria-current="page"]')
            .getBoundingClientRect();
          const bar = nav.querySelector('span[aria-hidden="true"]');
          return (
            bar.getBoundingClientRect().width > 0 &&
            Math.abs(bar.getBoundingClientRect().height - active.height) < 1 &&
            getComputedStyle(bar).opacity === "1" &&
            Math.abs(bar.getBoundingClientRect().top - active.top) < 1
          );
        }),
      "selection must follow the current page",
    );
    await page.getByText("未连接", { exact: true }).first().click();
    await page.waitForTimeout(150);
    assert.equal(
      calls,
      0,
      "checking registration must never launch Grok Build",
    );
    assert.ok(reads > initialReads);
    await page.evaluate(() => window.grokEvents.onmessage({ data: "true" }));
    await page
      .getByText("已连接", { exact: true })
      .first()
      .waitFor({ timeout: 400 });
    await page.evaluate(() => window.grokEvents.onmessage({ data: "false" }));
    await page
      .getByText("未连接", { exact: true })
      .first()
      .waitFor({ timeout: 400 });
  },
);
