//! Verifies the compact menu has one row per Agent and never queries billing.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const base = process.env.QUERYONE_TEST_CONSOLE;
test(
  "Q shows only active agents, separating concurrent work without billing requests",
  { skip: !base },
  async (t) => {
    const browser = await createRequire(import.meta.url)(
      "playwright",
    ).webkit.launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 244, height: 260 },
    });
    page.setDefaultTimeout(2500);
    const billing = [];
    let stream;
    await page.routeWebSocket("**/agent/ws", (socket) => {
      stream = socket;
      socket.send(
        JSON.stringify({
          type: "overview",
          workspaces: [
            {
              chats: [
                {
                  id: "a",
                  agent: "codex",
                  state: "running",
                  label: "[Image #1] 修复菜单",
                },
                { id: "b", agent: "codex", state: "running", label: "测试" },
                { agent: "cursor", state: "idle", label: "Old task" },
              ],
            },
          ],
        }),
      );
    });
    await page.route("**/__byok-api__/**", async (route) => {
      const path = new URL(route.request().url()).pathname.split(
        "/__byok-api__/",
      )[1];
      if (path.startsWith("api/")) {
        if (/overview|quotas|agents\//.test(path)) billing.push(path);
        return route.fulfill({ json: [] });
      }
      return route.fulfill({
        path: new URL("../dist/" + (path || "index.html"), import.meta.url)
          .pathname,
      });
    });
    await page.goto(base + "/__byok-api__/#/tray");
    await page.getByText("修复菜单", { exact: true }).waitFor();
    assert.equal(await page.locator("li").count(), 2);
    assert.equal(await page.locator("li img,li svg").count(), 2);
    await page.getByText("测试", { exact: true }).waitFor();
    assert.equal(await page.getByText("Old task").count(), 0);
    assert.equal(await page.locator("button,progress").count(), 0);
    assert.ok(
      await page.evaluate(() =>
        [
          document.documentElement,
          document.body,
          document.getElementById("root"),
        ].every(
          (el) => getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)",
        ),
      ),
      "corners must show the desktop through every layer",
    );
    const icon = page.locator("li > div").first();
    const ring = () =>
      icon.evaluate((el) => {
        const style = getComputedStyle(el, "::after");
        return [
          style.transform,
          style.animationIterationCount,
          getComputedStyle(el).transform,
        ];
      });
    const [start, repeats, mark] = await ring();
    assert.equal(
      repeats,
      "infinite",
      "the ring keeps spinning while work is active",
    );
    assert.equal(mark, "none", "the Agent icon stays still");
    await page.waitForTimeout(160);
    assert.notEqual((await ring())[0], start);
    await page.emulateMedia({ reducedMotion: "reduce" });
    assert.equal((await ring())[0], "none");
    assert.deepEqual(billing, []);
    assert.equal(
      (await page.locator("ul").locator("..").boundingBox()).height,
      64,
    );
    assert.equal(
      await page.getByText(/Claude Code|Codex|Grok Build/).count(),
      0,
    );
    stream.send(
      JSON.stringify({
        type: "overview",
        workspaces: [
          {
            chats: [
              { agent: "claude_code", state: "running", label: "检查代码" },
              { agent: "codex", state: "running", label: "修复菜单" },
            ],
          },
        ],
      }),
    );
    await page.getByText("检查代码").waitFor();
    assert.equal(
      (await page.locator("ul").locator("..").boundingBox()).height,
      64,
    );
    stream.send(
      JSON.stringify({
        type: "overview",
        workspaces: [
          {
            chats: Array.from({ length: 10 }, (_, i) => ({
              id: String(i),
              agent: "codex",
              state: "running",
              label: "Task " + i,
            })),
          },
        ],
      }),
    );
    await page
      .getByText("Task 9", { exact: true })
      .waitFor({ state: "attached" });
    assert.equal(await page.locator("li").count(), 10);
    assert.ok(
      await page
        .locator("ul")
        .evaluate(
          (el) => el.closest("#root").firstElementChild.offsetHeight <= 232,
        ),
    );
    stream.send(JSON.stringify({ type: "overview", workspaces: [] }));
    await page.getByText("暂无进行中的任务").waitFor();
    assert.equal(await page.locator("li").count(), 0);
    assert.equal(await page.getByText("修复菜单").count(), 0);
  },
);
