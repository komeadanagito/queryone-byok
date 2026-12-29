//! Verifies the compact menu has one row per Agent and never queries billing.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const base = process.env.QUERYONE_TEST_CONSOLE;
test("Windows and macOS can move and resize only the loopback dashboard", () => {
  const capability = JSON.parse(readFileSync(new URL("../src-tauri/capabilities/dashboard.json", import.meta.url), "utf8"));
  assert.deepEqual(capability.platforms.sort(), ["macOS", "windows"]);
  assert.deepEqual(capability.webviews, ["dashboard"]);
  assert.deepEqual(capability.remote.urls, ["http://127.0.0.1:*"]);
  assert.deepEqual(capability.permissions.sort(), [
    "core:window:allow-current-monitor",
    "core:window:allow-outer-position",
    "core:window:allow-set-position",
    "core:window:allow-set-size",
  ]);
});

const browserEngine = process.platform === "win32" ? "chromium" : "webkit";
const desktop = process.env.QUERYONE_TEST_DESKTOP;
test("the desktop publishes official quota states and handles sidebar session links", { skip: !desktop }, async (t) => {
  const browser = await createRequire(import.meta.url)("playwright")[browserEngine].launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN" });
  await page.goto(desktop + "/__byok-api__/#/tray");
  const result = await page.request.post(desktop + "/__byok-api__/api/desktop/show-session", {
    data: { session: "" },
  });
  assert.equal(result.status(), 400, "invalid session must reach the desktop handler");
  await page.locator("nav canvas[data-pet]").last().waitFor();
  assert.equal(await page.locator("nav canvas[data-pet]").count(), 5);
  for (const id of ["codex", "claude_code", "antigravity"]) {
    await page.locator('nav button[data-agent="' + id + '"]').click();
    await page.locator('aside > [data-for="' + id + '"] section').waitFor();
    await page.getByText("查询中…").waitFor({ state: "detached", timeout: 20000 });
  }
});

test(
  "tray shows cached official quotas above running tasks without contacting providers",
  { skip: !base },
  async (t) => {
    const browser = await createRequire(import.meta.url)(
      "playwright",
    )[browserEngine].launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 390, height: 700 },
    });
    page.setDefaultTimeout(2500);
    const billing = [];
    let stream;
    const sent = [];
    const opened = [];
    const quotas = {
      codex: {
        status: "ok",
        windows: [
          { label: "5h", remaining: 18 },
          { label: "weekly", remaining: 99 },
        ],
      },
      claude_code: {
        status: "ok",
        windows: [{ label: "weekly", remaining: 65 }],
      },
      antigravity: {
        status: "ok",
        windows: [
          { label: "Claude and GPT models · 5h", remaining: 46 },
          { label: "Gemini Models · 5h", remaining: 19 },
          { label: "Gemini Models · weekly", remaining: 48 },
          { label: "Claude and GPT models · weekly", remaining: 92 },
        ],
      },
    };
    await page.routeWebSocket("**/agent/ws", (socket) => {
      stream = socket;
      socket.onMessage((msg) => sent.push(JSON.parse(msg)));
      socket.send(
        JSON.stringify({
          type: "overview",
          quotas,
          workspaces: [
            {
              chats: [
                {
                  id: "a",
                  activity: "edit",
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
      if (path === "api/desktop/show-session")
        opened.push(route.request().postDataJSON());
      if (path.startsWith("api/")) {
        if (/overview|quotas|agents\//.test(path)) billing.push(path);
        return route.fulfill({ json: [] });
      }
      return route.fulfill({
        path: fileURLToPath(new URL("../dist/" + (path || "index.html"), import.meta.url)),
      });
    });
    await page.goto(base + "/__byok-api__/#/tray");
    const rail = page.locator('nav button[data-agent="codex"]');
    await rail.waitFor();
    const changeTheme = async (newValue) => {
      await page.evaluate(
        (value) =>
          window.dispatchEvent(
            new StorageEvent("storage", {
              key: "queryone-byok.theme",
              newValue: value,
            }),
          ),
        newValue,
      );
    };
    const surface = (locator) =>
      locator.evaluate((el) => getComputedStyle(el).backgroundColor);
    const dock = page.locator("aside nav");
    await changeTheme("default-light");
    assert.equal(await surface(dock), "rgb(255, 255, 255)");
    await changeTheme("default-dark");
    assert.notEqual(await surface(dock), "rgb(255, 255, 255)");
    await changeTheme("default-light");
    assert.equal(await dock.locator("[data-grip]").count(), 1);
    await rail.hover();
    await page.mouse.down();
    await page.mouse.move(26, 158, { steps: 4 });
    await page.mouse.up();
    assert.equal(await rail.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator("nav button[data-agent]").count(), 5);
    await page
      .locator('nav button[data-agent="codex"][data-left="18"]')
      .waitFor();
    await page.locator('nav button[data-agent="antigravity"]').hover();
    await page.getByText("Gemini Models", { exact: true }).waitFor();
    assert.equal(
      await surface(page.locator("aside > div").first()),
      "rgb(255, 255, 255)",
    );
    assert.equal(await page.locator("li").count(), 0);
    await page.mouse.move(380, 650);
    await page.locator("section").waitFor({ state: "hidden" });
    await rail.waitFor();
    assert.equal(await rail.getAttribute("aria-expanded"), "false");
    assert.ok((await rail.boundingBox()).width <= 40);
    await rail.hover();
    await page.getByText("修复菜单", { exact: true }).waitFor();
    await page.mouse.move(380, 650);
    await page.locator("section").waitFor({ state: "hidden" });
    await rail.click();
    await page.mouse.move(380, 650);
    await page.waitForTimeout(400);
    assert.equal(await rail.getAttribute("aria-expanded"), "true");
    await page.keyboard.press("Escape");
    await page.locator("section").waitFor({ state: "hidden" });
    await rail.click();
    await page.getByText("18%", { exact: true }).waitFor();
    await page.getByText("99%", { exact: true }).waitFor();
    assert.equal(await page.getByText("Gemini Models").count(), 0);
    await page.getByText("返回会话").click();
    await page.waitForTimeout(150);
    assert.deepEqual(opened, [{ session: "a" }]);
    await rail.click();
    const pets = page.locator("nav canvas[data-pet]");
    assert.equal(await pets.count(), 5);
    const actor = rail.locator("canvas");
    assert.equal(await actor.getAttribute("data-action"), "edit");
    const frame = () => actor.evaluate((c) => c.toDataURL());
    const firstFrame = await frame();
    await page.waitForTimeout(210);
    assert.notEqual(await frame(), firstFrame);
    assert.equal(await page.locator("nav canvas[data-action=idle]").count(), 4);
    assert.equal(await page.locator("li svg").count(), 2);
    assert.equal(await page.locator("li").count(), 2);
    assert.equal(await page.locator("li img,li svg").count(), 2);
    await page.getByText("测试", { exact: true }).waitFor();
    assert.equal(await page.getByText("Old task").count(), 0);
    assert.equal(await page.locator("section button,progress").count(), 0);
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
      await page
        .locator("li")
        .getByText(/Claude Code|Codex|Grok Build/)
        .count(),
      0,
    );
    stream.send(
      JSON.stringify({
        type: "overview",
        quotas,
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
    assert.equal(await page.getByText("检查代码").count(), 0);
    assert.equal(
      (await page.locator("ul").locator("..").boundingBox()).height,
      36,
    );
    stream.send(
      JSON.stringify({
        type: "overview",
        quotas,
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
          (el) => el.closest("#root").firstElementChild.offsetHeight <= 490,
        ),
    );
    stream.send(
      JSON.stringify({
        type: "overview",
        phases: { a: "waiting_for_approval", b: "completed" },
        workspaces: [
          {
            id: "project",
            chats: [
              { id: "a", agent: "codex", label: "Review" },
              { id: "b", agent: "codex", label: "Done" },
            ],
          },
        ],
      }),
    );
    await page
      .locator('li[data-state="waiting"]')
      .getByText("Review")
      .waitFor();
    await page
      .locator('li[data-state="completed"]')
      .getByText("Done")
      .waitFor();
    assert.equal(await actor.getAttribute("data-action"), "wait");
    await page.getByText("Review").click();
    stream.send(
      JSON.stringify({
        type: "chat",
        session: "a",
        readOnly: true,
        asked: [{ id: "old", kind: "command", subject: "read-only" }],
      }),
    );
    await page.getByText("请在会话中处理").waitFor();
    assert.equal(await page.getByText("仅允许一次").count(), 0);
    await page.getByText("关闭").click();
    await page.getByText("Review").click();
    await page.waitForTimeout(60);
    assert.deepEqual(sent.pop(), { attach: "a" });
    stream.send(
      JSON.stringify({
        type: "chat",
        session: "a",
        asked: [{ id: "req", kind: "command", subject: "cargo test" }],
      }),
    );
    await page.getByText("cargo test").waitFor();
    await page.getByText("仅允许一次").click();
    await page.waitForTimeout(60);
    assert.deepEqual(sent.pop(), {
      command: { type: "answer", id: "req", verdict: "approve" },
    });
    stream.send(JSON.stringify({ type: "overview", quotas, workspaces: [] }));
    await page.getByText("cargo test").waitFor({ state: "detached" });
    await page.getByText("暂无进行中的任务").waitFor();
    assert.equal(await page.locator("li").count(), 0);
    assert.equal(await page.getByText("修复菜单").count(), 0);
  },
);

test(
  "the sidebar keeps its rail in place when opening against the right edge",
  { skip: !base },
  async (t) => {
    const browser = await createRequire(import.meta.url)(
      "playwright",
    )[browserEngine].launch();
    t.after(() => browser.close());
    const page = await browser.newPage({
      viewport: { width: 390, height: 700 },
    });
    await page.addInitScript(() => {
      window.positions = [];
      window.isTauri = true;
      window.__TAURI_INTERNALS__ = {
        metadata: {
          currentWindow: { label: "dashboard" },
          currentWebview: { label: "dashboard" },
        },
        invoke: async (cmd, args) => {
          if (cmd.endsWith("current_monitor"))
            return {
              name: "test",
              size: { width: 2000, height: 1400 },
              position: { x: 0, y: 0 },
              scaleFactor: 2,
              workArea: {
                size: { width: 2000, height: 1400 },
                position: { x: 0, y: 0 },
              },
            };
          if (cmd.endsWith("outer_position"))
            return window.positions.at(-1) ?? { x: 1900, y: 200 };
          if (cmd.endsWith("set_position"))
            window.positions.push(args.value.toJSON().Physical);
        },
      };
    });
    await page.routeWebSocket("**/agent/ws", () => {});
    await page.route("**/__byok-api__/**", (r) =>
      r.fulfill({
        path: fileURLToPath(new URL(
          "../dist/" +
            (new URL(r.request().url()).pathname.split("/__byok-api__/")[1] ||
              "index.html"),
          import.meta.url,
        )),
      }),
    );
    await page.route("**/__byok-api__/api/**", (r) => r.fulfill({ json: {} }));
    await page.goto(base + "/__byok-api__/#/tray");
    await page.locator("nav button").first().click({ timeout: 3000 });
    await page.waitForFunction(
      () => window.positions.at(-1)?.x === 1302,
      null,
      { timeout: 1400 },
    );
    await page.keyboard.press("Escape");
    await page.waitForFunction(
      () => window.positions.at(-1)?.x === 1900,
      null,
      { timeout: 1400 },
    );
    await page.mouse.move(22, 12);
    await page.mouse.down();
    await page.mouse.move(12, 52, { steps: 6 });
    await page.mouse.up();
    await page.waitForFunction(
      () =>
        window.positions.at(-1)?.x === 1880 &&
        window.positions.at(-1)?.y === 280,
      null,
      { timeout: 1300 },
    );
  },
);
