//! Exercises the built IDE through the Agent switch and the native file bridge in the real shell.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const base = process.env.QUERYONE_TEST_DESKTOP;
const engine = process.env.ENGINE ?? (process.platform === "win32" ? "chromium" : "webkit");

const options = { skip: !base };

async function openIde(t, sync) {
  const browser = await createRequire(import.meta.url)("playwright")[engine].launch();
  t.after(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1080, height: 720 },
    locale: "zh-CN",
    userAgent: engine === "webkit" ? "Macintosh; Mac OS X" : "Windows NT 10.0",
  });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.addInitScript(() => {
    if (window !== top) return;
    window.saves = [];
    window.entries = [];
    window.terminals = [];
    window.gitHub = [];
    window.ideJobs = [];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
      invoke: async (command, args) => {
        if (command === "workspace_ide") {
          const { root, id, request, output } = args;
          window.ideJobs.push([root, id, request.type]);
          if (request.type === "watch") output.onmessage({ type: "files", paths: ["Dockerfile"] });
          if (request.type === "read" && request.path === "missing") throw new Error("file not found");
          return request.type === "read" ? "FROM " + root.split("/").at(-1) : null;
        }
        if (command === "workspace_save") window.saves.push(args);
        if (["workspace_create", "workspace_rename", "workspace_delete"].includes(command))
          window.entries.push([command, args]);
        if (command === "workspace_github_login") {
          window.gitHub.push(args.request.action);
          if (args.request.action === "cancel") {
            window.finishLogin();
            return;
          }
          args.request.output.onmessage("DEMO-1234");
          return new Promise((resolve) => {
            window.finishLogin = resolve;
          });
        }
        if (command === "plugin:clipboard-manager|write_text") {
          if (window.slowClipboard)
            await new Promise((done) => {
              window.resumeClipboard = done;
            });
          if (window.denyClipboard) throw new Error("Clipboard unavailable");
          window.gitHub.push(args.text);
        }
        if (command === "workspace_terminal") {
          if (args.request.action === "profiles") return [{ kind: "powershell" }, { kind: "cmd" }];
          window.terminals.push({ id: args.id, ...args.request });
          return null;
        }
        return false;
      },
      transformCallback: () => 1,
    };
  });
  const workspaces = ["alpha", "beta"].map((id) => ({
    id: "/repo/" + id,
    chats: [{ id, label: "Agent " + id, agent: "codex", state: "idle" }],
  }));
  const login = { authenticated: false, urls: [], browserAvailable: true };
  await page.route("**/__byok-api__/api/models",route=>route.fulfill({json:[
    {model_hash:"sample-model",display_name:"Local model",model_id:"code",base_url:"http://localhost",group_name:"Sample",type:"openai"},
  ]}));
  await page.route("**/desktop/open-external-url", (route) => {
    login.urls.push(route.request().postDataJSON().url);
    if (!login.browserAvailable) return route.fulfill({ status: 500, body: "Browser unavailable" });
    return route.fulfill({ status: 204 });
  });
  await page.routeWebSocket("**/agent/ws", (socket) => {
    const send = (reply) => socket.send(JSON.stringify(reply));
    let session;
    const publish = (update) =>
      send({
        type: "chat",
        session,
        agent: "codex",
        open: true,
        from: 1,
        rows: [],
        ...update,
      });
    socket.onMessage((data) => {
      const { attach, command } = JSON.parse(data);
      if (attach) {
        session = attach;
        if (sync) sync.publish = publish;
        send({
          type: "chat",
          session,
          agent: "codex",
          open: true,
          running: Boolean(sync),
          externalRunning: Boolean(sync),
          externalTurnId: sync ? "turn-a" : undefined,
          model: "gpt-5",
          mode: "ask",
          context: { used: 800, limit: 4000, skills: ["design"], mcp: ["search"] },
          from: 0,
          rows: [{ kind: "human", key: "request", text: "Message in " + session }],
        });
      }
      if (!command) return;
      const { type, path } = command;
      if (sync && type === "terminal_screen") {
        if (command.includeOutput) sync.reads++;
        send({
          type: "done",
          screen: sync.pane ?? null,
          sessionOutput: command.includeOutput && !sync.pane ? sync.output : undefined,
        });
      } else if (sync && type === "stop") {
        sync.sent.push(command);
        if (sync.refuseStop) send({ type: "refused", code: "interrupt_unavailable" });
        else {
          send({ type: "done" });
          publish({ running: false });
        }
      } else if (sync && type === "slash_commands") {
        send({ type: "menu", items: (sync.commands ?? []).map((id) => ({ id })) });
      } else if (sync && type === "send") {
        sync.sent.push(command);
        send({ type: "done", queued: true });
        publish({
          running: true,
          externalRunning: true,
          externalTurnId: "turn-a",
          codexQueue: [{ id: "entry", text: command.text, images: 0 }],
        });
      } else if (type === "project_files") send({ type, entries: [{ path: "Dockerfile", kind: "file" }] });
      else if (type === "project_preview")
        send({
          type,
          path,
          bodyBase64: Buffer.from("FROM " + session).toString("base64"),
          contentType: "text/plain",
        });
      else if (type === "git_status") send({ type, status: { isRepo: true, files: [] } });
      else if (type === "git_pull_requests")
        send({
          type,
          provider: "github",
          repo: "org/alpha",
          ...(login.authenticated ? { items: [] } : { problem: "login" }),
        });
      else send({ type: "done" });
    });
    send({ type: "overview", reachable: true, cursor: true, workspaces });
  });

  await page.goto(base + "/__byok-api__/#/remote/agent");
  const frame = page.frameLocator("iframe");
  const button = (name) => frame.getByRole("button", { name, exact: true });
  const brand = page.locator('[aria-label="QueryOne-Byok"]');
  const before = engine === "chromium" ? await brand.boundingBox() : null;
  const surface = await page
    .locator("iframe")
    .evaluate((el) => getComputedStyle(el.parentElement).backgroundColor);
  await page.locator("[data-agent-switch] button").click();
  await frame.getByRole("navigation", { name: "工具窗口" }).waitFor();
  return { page, frame, button, brand, before, surface, login };
}

test(
  "all IDE controls remain clickable beside the brand and window buttons at minimum width during a run",
  options,
  async (t) => {
    const { page, frame, button, brand } = await openIde(t);
    await page.setViewportSize({ width: 900, height: 620 });
    if (engine === "chromium")
      await brand.evaluate((el) => {
        el.style.width = "200px";
      });
    await button("语言服务").click();
    await button("信任项目并启用").click();
    await page.keyboard.press("Escape");
    await button("运行配置").click();
    await button("编辑运行配置").click();
    await frame.getByLabel("配置名称").fill("Integration test configuration with a long title");
    await frame.getByLabel("可执行文件").fill("node");
    await button("保存配置").click();
    await button("运行").click();
    await button("停止运行").waitFor();
    const buttons = [
      "切换项目",
      "运行配置",
      "运行",
      "调试",
      "运行测试",
      "停止运行",
      "随处搜索",
      "终端",
      "对话栏",
      "返回 Agent",
    ];
    for (const width of [900, 1080, 1440]) {
      await page.setViewportSize({ width, height: 720 });
      await frame.locator("[data-ide-toolbar]").evaluate(async () => {
        await document.fonts.ready;
        await new Promise(requestAnimationFrame);
      });
      let right = engine === "chromium" ? await brand.evaluate((el) => el.getBoundingClientRect().right) : 0;
      const gap = await page.evaluate(() => {
        const doc = document.querySelector("iframe").contentDocument;
        const start = doc.querySelector(".ide-project-switch").getBoundingClientRect().right;
        const end = doc.querySelector(".ide-run-choice").getBoundingClientRect().left;
        const item = document.elementFromPoint((start + end) / 2, 17);
        const drag = document.querySelector("[data-tauri-drag-region]").getBoundingClientRect();
        return { start, end, draggable: item?.hasAttribute("data-tauri-drag-region"), width: drag.width };
      });
      assert.ok(
        gap.width >= 44 && gap.draggable,
        "blank title space must remain draggable at " + width + " " + JSON.stringify(gap),
      );
      for (const name of buttons) {
        const item = button(name);
        const box = await item.boundingBox();
        assert.ok(
          box && box.width >= 22 && box.x >= right - 0.5 && box.x + box.width <= width,
          name + " overlaps the previous control at " + width,
        );
        right = box.x + box.width;
        if (await item.isEnabled()) await item.click({ trial: true, timeout: 2000 });
      }
    }
  },
);

test(
  "IDE completion model selection requires explicit consent and only returns its stable id",
  options,
  async (t) => {
    const { page, frame } = await openIde(t);
    const choose = () =>
      frame.locator("[data-project-ide]").evaluate(() => {
        window.modelResult = "waiting";
        const event = new CustomEvent("ide-completion-model", {
          cancelable: true,
          detail: {
            model: "",
            complete: true,
            signal: new AbortController().signal,
            resolve: (value) => {
              window.modelResult = value;
            },
          },
        });
        return !window.frameElement.dispatchEvent(event);
      });
    const result = () => frame.locator("[data-project-ide]").evaluate(() => window.modelResult);
    assert.equal(await choose(), true);
    const dialog = page.getByRole("dialog", { name: "AI 行内补全" });
    await dialog.waitFor();
    const submit = dialog.getByRole("button", { name: "选择并补全" });
    assert.equal(await submit.isEnabled(), false);
    await dialog.getByRole("button", { name: /补全模型/ }).click();
    await page.getByRole("option", { name: /Local model/ }).click();
    assert.equal(await result(), "waiting");
    await submit.click();
    assert.equal(await result(), "sample-model");
    await choose();
    await dialog.locator(":focus").waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await result(), null);
  },
);

test(
  "a replacement completion model picker dismisses the original and never submits an aborted request",
  options,
  async (t) => {
    const { page, frame } = await openIde(t);
    const host = frame.locator("[data-project-ide]");
    const responses = () => host.evaluate(() => window.replies);
    const choose = (name) =>
      host.evaluate((_, name) => {
        window.replies ??= [];
        window.picker = new AbortController();
        const detail = Object.freeze({
          model: "sample-model",
          complete: true,
          signal: window.picker.signal,
          resolve: (value) => window.replies.push([name, value]),
        });
        return !window.frameElement.dispatchEvent(
          new CustomEvent("ide-completion-model", { cancelable: true, detail }),
        );
      }, name);
    assert.equal(await choose("first"), true);
    const dialog = page.getByRole("dialog", { name: "AI 行内补全" });
    await dialog.waitFor({ timeout: 3000 });
    assert.equal(await choose("next"), true);
    assert.deepEqual(await responses(), [["first", null]]);
    await host.evaluate(() => window.picker.abort());
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual(await responses(), [["first", null]]);
  },
);

test(
  "desktop IDE streams file changes and closes the right subscription on cancellation",
  options,
  async (t) => {
    const { page, frame } = await openIde(t);
    const result = await frame.locator("[data-project-ide]").evaluate(async () => {
      const controller = new AbortController();
      const events = [];
      const reply = await new Promise((resolve, reject) => {
        const handled = !window.frameElement.dispatchEvent(
          new CustomEvent("workspace-tool", {
            cancelable: true,
            detail: {
              id: "watch-test",
              action: "ide",
              value: {
                root: "/repo/alpha",
                request: { type: "watch" },
                signal: controller.signal,
                emit: (event) => events.push(event),
                resolve,
                reject,
              },
            },
          }),
        );
        if (!handled) resolve("unhandled");
      });
      controller.abort();
      return { reply, events };
    });
    assert.deepEqual(result, { reply: null, events: [{ type: "files", paths: ["Dockerfile"] }] });
    await page.waitForFunction(() =>
      window.ideJobs.some(([, id, type]) => id === "watch-test" && type === "stop"),
    );
  },
);

test("the Python chooser stays inside the native title bar and creates a test with one desktop request", options, async (t) => {
  const { page, frame, button } = await openIde(t);
  await page.setViewportSize({ width: 1523, height: 933 });
  await button("新建").click();
  await button("Python 文件").click();
  const chooser = frame.getByRole("dialog", { name: "新建 Python 文件" });
  const bounds = await chooser.boundingBox();
  assert.deepEqual([bounds.width, bounds.height], [343, 156]);
  assert.ok(Math.abs(bounds.x - 582) <= 1 && Math.abs(bounds.y - 407) <= 1, JSON.stringify(bounds));
  await chooser.getByRole("textbox").fill("test_numbers");
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await chooser.waitFor({ state: "hidden" });
  const requests = await page.evaluate(() => window.entries);
  assert.equal(requests.length, 1);
  const [[command, { root, folder, name, contents }]] = requests;
  assert.deepEqual([command, root, folder, name], ["workspace_create", "/repo/alpha", "", "test_numbers.py"]);
  assert.match(contents, /class .+\(unittest.TestCase\)/);
  assert.equal(await page.evaluate(() => window.saves.length), 0);
});

test(
  "IDE context operations reach the main window with the chosen project and relative entry",
  options,
  async (t) => {
    const { page, frame } = await openIde(t);
    const row = frame.locator('.ide-tree button[title="Dockerfile"]');
    const choose = async (name) => {
      await row.click({ button: "right" });
      await frame.getByRole("menuitem", { name: new RegExp("^" + name) }).click();
    };
    await choose("复制路径");
    await page.waitForFunction(() => window.gitHub.includes("/repo/alpha/Dockerfile"));
    await choose("重命名");
    const dialog = frame.getByRole("dialog");
    await dialog.getByRole("textbox").fill("Containerfile");
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "hidden" });
    await choose("删除");
    assert.equal(await page.evaluate(() => window.entries.length), 1);
    await dialog.getByRole("button", { name: "移到回收站" }).click();
    await page.waitForFunction(() => window.entries.length === 2);
    const entry = { root: "/repo/alpha", path: "Dockerfile", directory: false };
    assert.deepEqual(await page.evaluate(() => window.entries), [
      ["workspace_rename", { ...entry, name: "Containerfile" }],
      ["workspace_delete", entry],
    ]);
  },
);

test(
  "the title bar opens with chat visible and project history closed on every IDE entry",
  options,
  async (t) => {
    const { page, frame, button } = await openIde(t);
    const icons = frame.locator("[data-ide-toolbar] .ide-icon");
    const metrics = await icons.evaluateAll((buttons) =>
      buttons.map((el) => {
        const svg = el.querySelector("svg");
        const box = svg.getBoundingClientRect();
        return {
          title: el.getAttribute("aria-label"),
          path: svg.innerHTML,
          size: box.width,
          mid: box.y + box.height / 2,
          hit: el.getBoundingClientRect().width,
        };
      }),
    );
    assert.deepEqual(
      metrics.map((m) => m.title),
      ["随处搜索", "终端", "对话栏"],
    );
    assert.equal(new Set(metrics.map((m) => m.path)).size, 3);
    assert.ok(metrics.every((m) => m.size >= 19 && m.hit >= 30 && m.mid === metrics[0].mid));
    const chat = button("对话栏");
    assert.equal(await chat.getAttribute("aria-pressed"), "true");
    const history = frame.getByRole("navigation", { name: "项目对话" });
    assert.equal(await history.count(), 0);
    await frame.getByText("Message in alpha", { exact: true }).waitFor();
    const header = frame.locator("[data-chat-tabs]");
    assert.deepEqual(
      await header
        .getByRole("button")
        .evaluateAll((items) => items.map((el) => el.getAttribute("aria-label"))),
      ["新建对话", "项目对话"],
    );
    const list = button("项目对话");
    await list.click();
    await history.waitFor();
    assert.equal(await history.innerText(), "Agent alpha");
    assert.equal(await list.getAttribute("aria-pressed"), "true");
    const settledColor = async (el) => {
      // Opening the list moves the button out from under the pointer, interrupting its hover transition.
      while (el.getAnimations().some((animation) => animation.transitionProperty === "color"))
        await new Promise(requestAnimationFrame);
      return getComputedStyle(el).color;
    };
    const selected = await chat.evaluate(settledColor);
    assert.notEqual(selected, await button("终端").evaluate(settledColor));
    assert.equal(await list.evaluate(settledColor), selected);
    await list.click();
    assert.equal(await list.getAttribute("aria-pressed"), "false");
    await chat.click();
    assert.equal(await chat.getAttribute("aria-pressed"), "false");
    assert.equal(await list.count(), 0);
    await chat.click();
    await list.click();
    await history.waitFor();
    await button("返回 Agent").click();
    await page.locator("[data-agent-switch] button").click();
    await header.waitFor();
    assert.equal(await chat.getAttribute("aria-pressed"), "true");
    assert.equal(await list.getAttribute("aria-pressed"), "false");
    assert.equal(await history.count(), 0);
  },
);

test(
  "live Codex output follows the original chat and queued messages only appear once",
  options,
  async (t) => {
    const sync = { reads: 0, sent: [], output: "$ npm test\nPASS alpha\n› not a draft\n  gpt-5 · project" };
    const { frame, button } = await openIde(t, sync);
    const input = frame.locator("textarea:visible").last();
    await input.waitFor();
    if (engine === "chromium") assert.match(await input.getAttribute("placeholder"), /排队发送/);
    assert.ok(await button("停止生成").isEnabled());
    assert.equal(await button("发送").count(), 0);
    await button("查看原终端").click();
    await frame.getByText("PASS alpha", { exact: false }).waitFor();
    assert.equal(await input.inputValue(), "");
    sync.output += "\nupdated without clicking refresh";
    await frame.getByText("updated without clicking refresh", { exact: false }).waitFor();
    assert.ok(sync.reads >= 2);
    await input.fill("接着验证");
    assert.ok(await button("停止生成").isEnabled());
    await button("发送").click();
    await frame.getByText(/等待原 Codex 会话处理/).waitFor();
    assert.equal(await frame.getByText("接着验证", { exact: true }).count(), 1);
    assert.deepEqual(sync.sent, [{ type: "send", session: "alpha", text: "接着验证" }]);
    sync.publish({ rows: [{ kind: "human", key: "echo", text: "接着验证" }] });
    await frame.getByText(/等待原 Codex 会话处理/).waitFor({ state: "hidden" });
    assert.equal(await frame.getByText("接着验证", { exact: true }).count(), 1);
    await button("查看原终端").click();
    assert.equal(await frame.getByText("PASS alpha", { exact: false }).count(), 0);
    sync.publish({ running: true, from: 2 });
    await button("停止生成").waitFor();
  },
);

test(
  "stopping only the displayed Codex turn preserves drafts and allows retry after refusal",
  options,
  async (t) => {
    const sync = { reads: 0, sent: [], refuseStop: true };
    const { frame, button } = await openIde(t, sync);
    const input = frame.locator("textarea:visible").last();
    await input.fill("保留这条草稿");
    const stop = button("停止生成");
    await stop.click({ timeout: 2200 });
    await frame
      .getByText(/无法中断原 Codex 会话/)
      .first()
      .waitFor();
    const expected = { type: "stop", session: "alpha", turnId: "turn-a" };
    assert.deepEqual(sync.sent, [expected]);
    assert.equal(await input.inputValue(), "保留这条草稿");
    sync.refuseStop = false;
    await stop.click();
    await stop.waitFor({ state: "hidden" });
    assert.deepEqual(sync.sent, [expected, expected]);
    assert.equal(await input.inputValue(), "保留这条草稿");
    assert.ok(await button("发送").isEnabled());
  },
);

test(
  "Agent and IDE offer /status while Codex runs without a terminal, without sending it to the model",
  options,
  async (t) => {
    const sync = { reads: 0, sent: [], commands: ["status", "diff", "review"] };
    const { frame, button, page } = await openIde(t, sync);
    const input = frame.locator("textarea:visible").last();
    await input.fill("/sta");
    const menu = frame.getByRole("listbox", { name: "斜杠指令" });
    const status = menu.getByRole("option", { name: /\/status/ });
    await status.waitFor({ timeout: 2500 });
    assert.equal(await status.count(), 1);
    assert.equal(await status.getAttribute("aria-selected"), "true");
    assert.equal(await input.getAttribute("aria-expanded"), "true");
    const pet = frame.locator(".composer-pet");
    assert.equal(await pet.isVisible(), false, "the menu must not cut through the composer pet");
    const bounds = await menu.boundingBox();
    assert.ok(bounds.y >= 0 && bounds.y + bounds.height <= (await input.boundingBox()).y);
    await input.press("Escape");
    await menu.waitFor({ state: "hidden" });
    await pet.waitFor({ state: "visible" });
    assert.equal(await input.inputValue(), "/sta");
    await input.fill("/stat");
    await status.waitFor();
    await input.press("Enter");
    const result = frame.getByRole("region", { name: "会话状态" });
    await result.waitFor();
    assert.match(await result.innerText(), /gpt-5/);
    assert.match(await result.innerText(), /20%/);
    assert.equal(await input.inputValue(), "");
    assert.ok(await button("停止生成").isEnabled());
    await result.getByRole("button", { name: "关闭" }).click();
    await input.fill("/");
    await menu.waitFor();
    await input.press("ArrowDown");
    await input.press("ArrowUp");
    assert.equal(await status.getAttribute("aria-selected"), "true");
    await input.fill("/model");
    await input.press("Enter");
    await frame.getByPlaceholder("搜索模型…").waitFor();
    await page.keyboard.press("Escape");
    await input.fill("/status");
    await button("发送").click();
    await result.waitFor();
    await button("返回 Agent").click();
    await input.fill("/sta");
    await status.click();
    await result.waitFor();
    assert.deepEqual(sync.sent, []);
  },
);

test("slash navigation wraps, and status and terminal output share the same space", options, async (t) => {
  const sync = { reads: 0, sent: [], pane: "local terminal output" };
  const { frame, button } = await openIde(t, sync);
  const input = frame.locator("textarea:visible").last();
  await input.fill("/");
  const menu = frame.getByRole("listbox", { name: "斜杠指令" });
  await menu.waitFor();
  await input.press("ArrowUp");
  const last = menu.getByRole("option", { name: /\/settings/ });
  await last.waitFor({ timeout: 2500 });
  assert.equal(await last.getAttribute("aria-selected"), "true");
  await input.press("ArrowDown");
  await input.press("Tab");
  const result = frame.getByRole("region", { name: "会话状态" });
  await result.waitFor();
  await button("查看原终端").click();
  const output = frame.locator("pre").filter({ hasText: "local terminal output" });
  await output.waitFor({ timeout: 3000 });
  assert.equal(await result.isVisible(), false);
  await input.fill("/status");
  await input.press("Enter");
  await result.waitFor();
  assert.equal(await output.isVisible(), false);
  await input.fill("/stop");
  await input.press("Enter");
  await button("停止生成").waitFor({ state: "hidden" });
  assert.deepEqual(sync.sent, [{ type: "stop", session: "alpha", turnId: "turn-a" }]);
});

test(
  "a live terminal pane keeps the reader's scroll position when another command finishes",
  options,
  async (t) => {
    const sync = { reads: 0, sent: [], pane: "shell output\n".repeat(50) };
    const { frame, button } = await openIde(t, sync);
    await button("查看原终端").click();
    const output = frame.locator("pre").filter({ hasText: "shell output" });
    await output.waitFor();
    await frame.getByText("原终端 · 只读").waitFor();
    assert.ok(await output.evaluate((el) => el.scrollTop > 0));
    await output.evaluate((el) => {
      el.scrollTop = 25;
      el.dispatchEvent(new Event("scroll"));
    });
    sync.pane += "finish first check\n";
    await frame.getByText(/finish first check/).waitFor();
    assert.ok(Math.abs((await output.evaluate((el) => el.scrollTop)) - 25) <= 1);
    await output.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      el.dispatchEvent(new Event("scroll"));
    });
    sync.pane += "finish second check";
    await frame.getByText(/finish second check/).waitFor();
    assert.ok(await output.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight <= 2));
  },
);

test(
  "browser authorization copies the code, opens GitHub and refreshes the IDE without a terminal",
  options,
  async (t) => {
    const { page, frame, button, login } = await openIde(t);
    await button("拉取请求").click();
    await button("登录 GitHub").click();
    await frame.getByText("DEMO-1234", { exact: true }).waitFor();
    await button("重新打开授权页").waitFor();
    assert.deepEqual(login.urls, ["https://github.com/login/device"]);
    assert.deepEqual(await page.evaluate(() => window.gitHub), ["start", "DEMO-1234"]);
    await button("取消授权").click();
    await page.waitForFunction(() => window.gitHub.includes("cancel"));
    await button("登录 GitHub").click();
    await frame.getByText("DEMO-1234", { exact: true }).waitFor();
    await button("重新打开授权页").waitFor();
    login.authenticated = true;
    await page.evaluate(() => window.finishLogin());
    await frame.locator("[data-files]").getByRole("searchbox").waitFor();
    assert.deepEqual(await page.evaluate(() => window.terminals), []);
  },
);

test(
  "the GitHub code is visible before the OS finishes copying it and cancelling prevents a late browser",
  options,
  async (t) => {
    const { page, frame, button, login } = await openIde(t);
    await page.evaluate(() => {
      window.slowClipboard = true;
    });
    await button("拉取请求").click();
    await button("登录 GitHub").click();
    await page.waitForFunction(() => !!window.resumeClipboard);
    await frame.getByText("DEMO-1234", { exact: true }).waitFor({ timeout: 1600 });
    await button("取消授权").click();
    await page.evaluate(() => window.resumeClipboard());
    await page.waitForFunction(() => window.gitHub.includes("cancel") && window.gitHub.includes("DEMO-1234"));
    await button("登录 GitHub").waitFor();
    assert.deepEqual(login.urls, []);
  },
);

test(
  "GitHub sign-in keeps the code and the official address available if the OS refuses to copy or open",
  options,
  async (t) => {
    const { page, frame, button, login } = await openIde(t);
    await page.evaluate(() => {
      window.denyClipboard = true;
    });
    await button("拉取请求").click();
    await button("登录 GitHub").click();
    const manual = frame.getByText("github.com/login/device", { exact: true });
    await frame.getByText(/请复制下方验证码/).waitFor();
    await manual.waitFor();
    await frame.getByText("DEMO-1234", { exact: true }).waitFor();
    assert.deepEqual(login.urls, []);
    await page.evaluate(() => {
      window.denyClipboard = false;
    });
    await button("复制验证码").click();
    await frame.getByText(/验证码已复制/).waitFor();
    login.browserAvailable = false;
    await button("打开授权页").click();
    const refused = frame.getByText(/无法打开浏览器/);
    await refused.waitFor();
    await manual.waitFor();
    assert.deepEqual(login.urls, ["https://github.com/login/device"]);
    login.browserAvailable = true;
    await button("打开授权页").click();
    await button("重新打开授权页").waitFor();
    assert.equal(await refused.count(), 0);
    assert.deepEqual(await page.evaluate(() => window.gitHub), ["start", "DEMO-1234"]);
    await button("项目").click();
    await page.waitForFunction(() => window.gitHub.includes("cancel"));
    assert.deepEqual(await page.evaluate(() => window.terminals), []);
  },
);

test(
  "project switching keeps unsaved tabs isolated and tray navigation reveals the requested chat",
  options,
  async (t) => {
    const { page, frame, button, brand, before, surface } = await openIde(t);
    const bar = frame.locator("[data-ide-toolbar]");
    assert.equal(await bar.evaluate((el) => getComputedStyle(el).backgroundImage), "none");
    assert.equal(await bar.evaluate((el) => getComputedStyle(el).backgroundColor), surface);
    await page.emulateMedia({ colorScheme: "dark" });
    await page.locator('iframe[data-agent-theme="dark"]').waitFor();
    assert.equal(
      await bar.evaluate((el) => getComputedStyle(el).backgroundColor),
      await page.locator("iframe").evaluate((el) => getComputedStyle(el.parentElement).backgroundColor),
    );
    await page.emulateMedia({ colorScheme: "light" });
    await page.locator('iframe[data-agent-theme="light"]').waitFor();
    if (before) {
      assert.deepEqual(
        await brand.boundingBox(),
        before,
        "opening the IDE must not replace or move the logo",
      );
      await brand.getByText("byok").waitFor();
      await brand.evaluate((el) => {
        el.style.width = "200px";
      });
      await page.waitForFunction(() => {
        const logo = document.querySelector('[aria-label="QueryOne-Byok"]');
        const chooser = document.querySelector("iframe").contentDocument.querySelector(".ide-project-switch");
        return chooser.getBoundingClientRect().left > logo.getBoundingClientRect().right;
      });
    }
    await button("切换项目").click({ trial: true });
    if (engine === "chromium") {
      await button("终端").click();
      await page.waitForFunction(() => window.terminals.some((entry) => entry.action === "open"));
      await button("选择终端").click();
      await frame.getByRole("menuitem", { name: "Command Prompt" }).click();
      await page.waitForFunction(
        () => window.terminals.filter((entry) => entry.action === "open").length === 2,
      );
      assert.deepEqual(
        await page.evaluate(() =>
          window.terminals
            .filter((entry) => entry.action === "open")
            .map((entry) => [entry.path, entry.profile.kind]),
        ),
        [
          ["/repo/alpha", "powershell"],
          ["/repo/alpha", "cmd"],
        ],
      );
      await button("隐藏终端").click();
    }
    const openFile = () => frame.locator('.ide-tree button[title="Dockerfile"]').click();
    const editor = frame.locator(".cm-content");
    const switchProject = async (name) => {
      await button("切换项目").click();
      await frame.locator('.ide-project-menu button[title="/repo/' + name + '"]').click();
    };
    await openFile();
    await editor.waitFor();
    await editor.evaluate(async () => {
      await document.fonts.load('14px "JetBrains Mono"');
      if (
        !Array.from(document.fonts).some(
          (face) => face.family.includes("JetBrains Mono") && face.status === "loaded",
        )
      )
        throw new Error("The embedded IDE could not load the local editor font");
    });
    await page.keyboard.insertText("# ");
    await switchProject("beta");
    if (engine === "chromium") {
      await page.waitForFunction(
        () => window.terminals.filter((entry) => entry.action === "close").length === 2,
      );
      assert.equal(
        await page.evaluate(() => window.terminals.filter((entry) => entry.action === "open").length),
        2,
      );
    }
    assert.equal(await frame.getByRole("tab", { name: "Dockerfile" }).count(), 0);
    await openFile();
    await editor.waitFor();
    assert.equal(await editor.innerText(), "FROM beta");
    await switchProject("alpha");
    await editor.waitFor();
    assert.equal(await editor.innerText(), "# FROM alpha");
    await page.keyboard.press("Control+s");
    await page.waitForFunction(() => window.saves.length === 1);
    assert.deepEqual(await page.evaluate(() => window.saves[0]), {
      root: "/repo/alpha",
      path: "Dockerfile",
      original: "FROM alpha",
      text: "# FROM alpha",
    });
    await page.evaluate(() => {
      location.hash = "#/remote/agent?session=beta";
    });
    await frame.getByText("Message in beta", { exact: true }).waitFor();
    await button("返回 Agent").click();
    await page.locator("[data-agent-switch] button").waitFor();
    assert.equal(await page.locator("iframe[data-ide]").count(), 0);
  },
);
