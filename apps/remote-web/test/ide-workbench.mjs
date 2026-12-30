//! Checks desktop file navigation, conversation stability and project tools at actual window sizes.
import { hostPage } from "./ide-host.mjs";
import assert from "node:assert/strict";
import test from "node:test";

const options = { skip: !process.env.IDE_VITE_URL };

async function openWorkbench(t) {
  const { page, shell } = await hostPage(t);
  await page.evaluate(async () => {
    const { createElement: h, createRoot, flushSync, useRemoteStore } = window.ideTest;
    const root = "E:/work/" + "long-project-path/".repeat(4) + "project";
    window.files = ["AGENTS.md", "very-long-document-name-".repeat(6) + ".ts"];
    const workspaces = [{ id: root, chats: [{ id: "one", label: "First chat", agent: "codex" }] }];
    window.requests = [];
    window.listRequests = 0;
    window.repo = { type: "git_pull_requests", provider: "codeup", repo: "company/team/project" };
    useRemoteStore.setState({
      place: { kind: "session", workspace: root, session: "one" },
      locale: "zh",
      online: true,
      chat: { session: "one", agent: "codex", open: true, running: true },
      overview: { type: "overview", reachable: true, workspaces },
      previewProjectFile: async () => ({
        bodyBase64: btoa("test"),
        contentType: "text/plain",
        truncated: false,
      }),
      sendCommand: async ({ type }) => {
        if (type === "project_files")
          return { type, entries: window.files.map((path) => ({ path, kind: "file" })) };
        if (type === "git_status") return { type, status: { isRepo: true, files: [] } };
        if (type === "git_pull_requests") {
          window.listRequests++;
          return window.repo;
        }
        return { type: "done" };
      },
    });
    await import("/src/index.css");
    const { ProjectIde } = await import("/src/components/layout/ProjectIde.tsx");
    const { MessagesTimeline } = await import("/src/components/chat/MessagesTimeline.tsx");
    const mount = document.querySelector("#root");
    mount.classList.add("ide-window");
    mount.style.cssText = "position:relative; display:flex; height:100vh";
    const app = createRoot(mount);
    flushSync(() =>
      app.render([
        h(ProjectIde, { key: "ide", root, zh: true, exit() {} }),
        h(
          "main",
          { key: "chat", className: "relative flex min-h-0 min-w-0 flex-1 flex-col" },
          h(MessagesTimeline),
        ),
      ]),
    );
    window.addEventListener(
      "workspace-link",
      (e) => {
        e.stopImmediatePropagation();
        window.requests.push(e.detail.url);
      },
      true,
    );
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  return { page, shell, button };
}

test("the toolbar shows the terminal as a bottom pane and chat as a solid bubble", options, async (t) => {
  const { button } = await openWorkbench(t);
  const [frame, bottom] = await button("终端")
    .locator("svg rect")
    .evaluateAll((rects) =>
      rects.map((rect) => {
        const { x, y, width, height } = rect.getBoundingClientRect();
        return { x, y, width, height, fill: getComputedStyle(rect).fill };
      }),
    );
  assert.ok(frame && bottom && frame.width > frame.height && bottom.fill !== "none");
  assert.ok(
    bottom.y >= frame.y + frame.height / 2 &&
      bottom.y + bottom.height < frame.y + frame.height &&
      bottom.x > frame.x &&
      bottom.x + bottom.width < frame.x + frame.width,
    "the terminal is inset at the bottom of the window",
  );
  const bubble = button("对话栏").locator("svg path");
  assert.equal(await bubble.count(), 1);
  assert.notEqual(await bubble.evaluate((path) => getComputedStyle(path).fill), "none");
});

test(
  "chat header keeps new chat immediately left of project conversations even with a long title",
  options,
  async (t) => {
    const { page, shell, button } = await openWorkbench(t);
    const title = "一段很长的项目对话标题".repeat(8);
    await page.evaluate((label) => {
      const store = window.ideTest.useRemoteStore;
      const { overview } = store.getState();
      const project = overview.workspaces[0];
      store.setState({
        overview: { ...overview, workspaces: [{ ...project, chats: [{ ...project.chats[0], label }] }] },
      });
    }, title);
    assert.equal(await button("对话栏").getAttribute("aria-pressed"), "true");
    const history = page.getByRole("navigation", { name: "项目对话" });
    assert.equal(await history.count(), 0);
    const header = page.locator("[data-chat-tabs]");
    const create = header.getByRole("button", { name: "新建对话" });
    const list = header.getByRole("button", { name: "项目对话" });
    await header.getByTitle(title).waitFor();
    const outline = await list.locator('svg rect[stroke="currentColor"]').boundingBox({ timeout: 1500 });
    const pane = await list.locator('svg rect[fill="currentColor"]').boundingBox({ timeout: 1500 });
    assert.ok(outline.width > outline.height, "the history icon is a landscape window");
    assert.ok(
      pane.x > outline.x + outline.width / 2 &&
        pane.x + pane.width < outline.x + outline.width &&
        pane.y > outline.y &&
        pane.y + pane.height < outline.y + outline.height,
      "the window contains a filled, inset right sidebar",
    );
    for (const width of [1192, 900]) {
      await shell.setViewportSize({ width, height: 720 });
      const bounds = await header.boundingBox();
      const plus = await create.boundingBox();
      const tasks = await list.boundingBox();
      assert.ok(plus.width >= 30 && tasks.width >= 30 && plus.y === tasks.y);
      const gap = tasks.x - (plus.x + plus.width);
      assert.ok(gap >= 0 && gap <= 8);
      const inset = bounds.x + bounds.width - (tasks.x + tasks.width);
      assert.ok(inset >= 0 && inset <= 10);
      assert.ok(await header.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await list.click();
      await history.waitFor();
      const first = await history.getByRole("button").first().boundingBox();
      const top = (await history.boundingBox()).y;
      assert.ok(first.y >= top && first.y - top <= 8, "history starts at the top without a heading");
      const scales = await history
        .locator(".thread-current")
        .evaluate((row) =>
          row.getAnimations().some((a) => a.effect.getKeyframes().some((f) => f.scale || f.transform)),
        );
      assert.equal(scales, false, "the current task stays sharp when history opens");
      await header.getByTitle(title).waitFor();
      await list.click();
      await history.waitFor({ state: "hidden" });
    }
    await create.click();
    await header.locator("span[title='新建对话']").waitFor();
    assert.equal(
      await page.evaluate(() => {
        const { place, overview } = window.ideTest.useRemoteStore.getState();
        return place.kind === "draft" && place.workspace === overview.workspaces[0].id;
      }),
      true,
    );
  },
);

test("selecting a file never widens the tree or scales its text or editor tab", options, async (t) => {
  const { page } = await openWorkbench(t);
  const file = page.locator(".ide-tree [title='AGENTS.md']");
  await file.click();
  await page.locator(".cm-content").waitFor();
  const metrics = await page.evaluate(() => {
    const tree = document.querySelector(".ide-tree");
    const animations = [
      ...document.querySelectorAll(".ide-tree button, .ide-tree span, .ide-tabs [role=tab]"),
    ].flatMap((el) =>
      el
        .getAnimations()
        .flatMap((a) => a.effect.getKeyframes().filter((f) => f.transform || f.scale || f.translate)),
    );
    return { overflow: tree.scrollWidth - tree.clientWidth, effects: animations.length };
  });
  assert.deepEqual(metrics, { overflow: 0, effects: 0 });
  await page.locator(".ide-tree button[title$='.ts']").click();
  assert.equal(await page.locator(".ide-tree").evaluate((el) => el.scrollLeft), 0);
});

test(
  "the Codeup project offers its own merge requests instead of an empty GitHub filter",
  options,
  async (t) => {
    const { page, button } = await openWorkbench(t);
    await button("拉取请求").click();
    const panel = page.locator("[data-files]");
    await panel.getByText("Codeup", { exact: false }).first().waitFor();
    assert.equal(await panel.getByRole("searchbox").count(), 0);
    await button("查看合并请求").click();
    assert.deepEqual(await page.evaluate(() => window.requests), [
      "https://codeup.aliyun.com/company/team/project/merge_requests",
    ]);
  },
);

test("deeply nested files stay readable and clickable in a narrow project tree", options, async (t) => {
  const { page, button } = await openWorkbench(t);
  await page.evaluate(() => {
    const store = window.ideTest.useRemoteStore;
    const send = store.getState().sendCommand;
    store.setState({
      sendCommand: async (cmd) => {
        if (cmd.type !== "project_files") return send(cmd);
        const directory = cmd.directory || "";
        const prefix = directory ? directory + "/" : "";
        const more = prefix.split("/").length <= 15;
        return {
          type: cmd.type,
          entries: [{ kind: more ? "directory" : "file", path: prefix + (more ? "folder" : "AGENTS.md") }],
        };
      },
    });
    document.querySelector("[data-project-ide]").style.setProperty("--files-size", "212px");
  });
  await button("刷新项目").click();
  const tree = page.locator(".ide-tree");
  for (let i = 0; i < 15; i++)
    await tree
      .locator("button[aria-expanded=false]")
      .first()
      .evaluate((el) => el.click());
  const file = tree.locator('button[title$="/AGENTS.md"]');
  const width = await file.locator("span").evaluate((el) => el.getBoundingClientRect().width);
  assert.ok(width >= 68, "file label width: " + width);
  await file.click();
  await page.locator(".cm-content").waitFor();
  assert.equal(await tree.evaluate((el) => el.scrollWidth - el.clientWidth), 0);
});

test(
  "review tools can recover from a missing remote and still open GitHub when the CLI is unavailable",
  options,
  async (t) => {
    const { page, button } = await openWorkbench(t);
    await page.evaluate(() => {
      window.repo = { type: "git_pull_requests", problem: "no_remote" };
    });
    await button("拉取请求").click();
    const panel = page.locator("[data-files]");
    await panel.getByText("当前项目未配置 Git 远端").waitFor();
    assert.equal(await panel.getByRole("searchbox").count(), 0);
    assert.ok(await button("新建拉取请求").isDisabled());
    await page.evaluate(() => {
      window.repo = {
        type: "git_pull_requests",
        provider: "github",
        repo: "test/project",
        problem: "missing_cli",
      };
    });
    await button("重试").click();
    await button("下载 GitHub CLI").click();
    await button("在 GitHub 中查看").click();
    assert.deepEqual(await page.evaluate(() => window.requests), [
      "https://cli.github.com/",
      "https://github.com/test/project/pulls",
    ]);
    await page.evaluate(() => {
      window.repo = {
        type: "git_pull_requests",
        provider: "github",
        repo: "test/project",
        items: [{ title: "Fix tools", number: 1234, author: "dev", labels: [], state: "OPEN" }],
      };
    });
    await button("重试").click();
    await panel.getByRole("searchbox").fill("#1234");
    await panel.getByText("Fix tools").click();
    assert.equal(
      await page.evaluate(() => window.requests.at(-1)),
      "https://github.com/test/project/pull/1234",
    );
  },
);

async function requireGitHubSignIn(t) {
  const ui = await openWorkbench(t);
  await ui.page.evaluate(() => {
    window.repo = { type: "git_pull_requests", provider: "github", repo: "org/project", problem: "login" };
    window.logins = [];
    window.frameElement.addEventListener("workspace-tool", (event) => {
      if (event.detail.action === "github-login") window.logins.push(event.detail.value);
    });
  });
  await ui.button("拉取请求").click();
  await ui.page.locator("[data-files]").getByText("在 GitHub 中查看").waitFor();
  return ui;
}

test(
  "the IDE picks up an existing GitHub sign-in on return without opening a terminal",
  options,
  async (t) => {
    const { page, shell } = await requireGitHubSignIn(t);
    await page.evaluate(() => {
      window.repo = { ...window.repo, problem: undefined, items: [] };
    });
    await shell.evaluate(() => window.dispatchEvent(new Event("focus")));
    await page.locator("[data-files]").getByRole("searchbox").waitFor();
    assert.equal(await page.evaluate(() => window.logins.length), 0);
  },
);

test(
  "browser sign-in shows the device code, survives focus changes and reloads pull requests",
  options,
  async (t) => {
    const { page, button, shell } = await requireGitHubSignIn(t);
    const panel = page.locator("[data-files]");
    assert.doesNotMatch(await panel.innerText(), /gh auth login|终端/);
    await button("登录 GitHub").click();
    assert.equal(await button("登录 GitHub").count(), 0);
    await page.evaluate(() => {
      window.logins[0].verify({
        code: "ABCD-1234",
        copied: false,
        browser: "manual",
        copy: async () => {
          window.copied = true;
        },
        open: async () => {
          window.opened = true;
        },
      });
    });
    await panel.getByText("ABCD-1234", { exact: true }).waitFor();
    await panel.getByText("github.com/login/device", { exact: true }).waitFor();
    await button("复制验证码").click();
    await button("打开授权页").click();
    await shell.evaluate(() => window.dispatchEvent(new Event("focus")));
    assert.deepEqual(await page.evaluate(() => [window.copied, window.opened, window.listRequests]), [
      true,
      true,
      1,
    ]);
    await page.evaluate(() => {
      window.repo = {
        ...window.repo,
        problem: undefined,
        items: [{ number: 36, title: "Open the IDE", state: "OPEN", labels: [], author: "dev" }],
      };
      window.logins[0].resolve("success");
    });
    await panel.getByText("Open the IDE").waitFor();
    assert.equal(await page.evaluate(() => window.listRequests), 2);
    assert.equal(await panel.getByText("ABCD-1234").count(), 0);
  },
);

test(
  "a workspace reconnect cannot discard the current GitHub code or open a second browser",
  options,
  async (t) => {
    const { page, button } = await requireGitHubSignIn(t);
    await button("登录 GitHub").click();
    await page.evaluate(() => {
      window.logins[0].verify({ code: "DEMO-5678", browser: "opened", copied: true });
    });
    await page.getByText("DEMO-5678", { exact: true }).waitFor();
    for (const online of [false, true]) {
      await page.evaluate(async (online) => {
        window.ideTest.useRemoteStore.setState({ online });
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, online);
      assert.equal(await page.evaluate(() => window.logins[0].signal.aborted), false);
      assert.ok(await button("刷新拉取请求").isDisabled());
    }
    assert.deepEqual(await page.evaluate(() => [window.listRequests, window.logins.length]), [1, 1]);
    await page.evaluate(() => window.logins[0].resolve("failed"));
    await page.getByText(/授权未完成/).waitFor();
    assert.equal(await page.getByText("DEMO-5678").count(), 0);
    assert.ok(await button("刷新拉取请求").isEnabled());
  },
);

test(
  "cancelling, retrying or closing sign-in keeps late results out of the current panel",
  options,
  async (t) => {
    const { page, button } = await requireGitHubSignIn(t);
    await button("登录 GitHub").click();
    await button("取消授权").click();
    assert.equal(await page.evaluate(() => window.logins[0].signal.aborted), true);
    await button("登录 GitHub").click();
    await page.evaluate(() => {
      window.logins[0].resolve("success");
      window.logins[1].resolve("timeout");
    });
    await page.getByText(/授权超时/).waitFor();
    assert.equal(await page.evaluate(() => window.listRequests), 1);
    await button("登录 GitHub").click();
    await page.evaluate(() => window.logins[2].resolve("invalid_challenge"));
    await page.getByText(/无法识别 GitHub 验证码/).waitFor();
    assert.equal(await page.getByText(/正在获取一次性验证码/).count(), 0);
    await button("登录 GitHub").click();
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    assert.equal(await page.evaluate(() => window.logins[3].signal.aborted), true);
    await button("登录 GitHub").click();
    await button("隐藏工具窗口").click();
    await page.waitForFunction(() => window.logins[4].signal.aborted);
  },
);

test("opening long work details keeps the prompt and disclosure in place in the narrow chat", options, async (t) => {
  const { page, shell } = await openWorkbench(t);
  await shell.setViewportSize({ width: 1080, height: 720 });
  await page.evaluate(() => {
    const {useRemoteStore} = window.ideTest;
    useRemoteStore.setState({
      chat: {session: "one", open:true, running:false},
      rows: [
        {key:"user", kind:"human", text:"检查修改"},
        ...Array.from({ length: 25 }, (_, i) => ({
          key:"run"+i, kind:"tool", tool:{kind:"run", title:"Run", command:"npm test "+i, output:"passed"},
        })),
        {key:"answer", kind:"assistant", blocks:[{kind:"paragraph", runs:[{text:"已完成"}]}]},
      ],
    });
  });
  const row = page.locator('[data-group-key="user"]');
  const prompt = row.getByText("检查修改", {exact:true});
  await prompt.waitFor();
  assert.ok((await prompt.boundingBox()).width >= (await row.boundingBox()).width * .95);
  const summary = page.getByRole("button",{name:/25 个执行步骤/});
  const top = (await summary.boundingBox()).y;
  await summary.click();
  await page.getByText("npm test 0",{exact:true}).waitFor();
  await page.waitForTimeout(100);
  assert.ok(Math.abs((await summary.boundingBox()).y - top) <= 1);
  await page.getByRole("button",{name:"回到底部"}).click();
  await page.getByText("已完成",{exact:true}).waitFor();
  assert.ok((await page.getByText("已完成",{exact:true}).boundingBox()).y < 720);
  await page.evaluate(() => {
    const {useRemoteStore} = window.ideTest;
    useRemoteStore.setState(state => ({
      place: {...state.place, session: "two"}, chat: {...state.chat, session: "two"},
      rows: state.rows.map(row => ({...row})),
    }));
  });
  await page.waitForTimeout(100);
  assert.equal(await summary.getAttribute("aria-expanded"), "false", "another conversation starts collapsed even when step keys match");
});

test(
  "streaming and remeasuring an IDE conversation keeps the bottom pinned until the reader scrolls up",
  options,
  async (t) => {
    const { page } = await openWorkbench(t);
    const chat = page.locator("main .topbar-scroll-fade");
    await chat.waitFor();
    const result = await chat.evaluate(async (el) => {
      const { useRemoteStore, flushSync } = window.ideTest;
      const answer = (key, text) => ({
        key,
        kind: "assistant",
        blocks: [{ kind: "paragraph", runs: [{ text }] }],
      });
      const rows = Array.from({ length: 47 }, (_, i) => {
        const text = "row " + i + " " + "a longer message with details. ".repeat(1 + (i % 4));
        return i % 2 ? answer("q" + i, text) : { key: "q" + i, kind: "human", text };
      });
      const tick = () => new Promise((r) => requestAnimationFrame(r));
      const publish = () => flushSync(() => useRemoteStore.setState({ rows: [...rows] }));
      const distance = () => Math.round(el.scrollHeight - el.clientHeight - el.scrollTop);
      publish();
      for (let i = 0; i < 7; i++) await tick();
      const gaps = [];
      const hidden = [];
      const check = () => {
        gaps.push(distance());
        const tail = el.querySelector('[data-group-key="' + rows.at(-1).key + '"]');
        if (!tail || tail.getBoundingClientRect().bottom <= el.getBoundingClientRect().top)
          hidden.push(rows.at(-1).key);
      };
      const beforePaint = new ResizeObserver(() => gaps.push(distance()));
      beforePaint.observe(el.firstElementChild);
      for (const width of [335, 312, 356, 388, 321]) {
        document.querySelector("[data-project-ide]").style.setProperty("--chat-size", width + "px");
        await tick();
      }
      for (let i = 0; i < 10; i++) {
        const key = "added" + i;
        const text = "Question " + i + " " + "更改说明及验证结果。".repeat(i + 3);
        rows.push(i % 2 ? answer(key, text) : { key, kind: "human", text });
        publish();
        await tick();
        check();
        await tick();
        check();
      }
      for (let i = 0; i < 8; i++) {
        const last = rows.at(-1);
        rows[rows.length - 1] = answer(
          last.key,
          last.blocks[0].runs[0].text + "追加一行，显示任务当前运行进度。".repeat(3),
        );
        publish();
        await tick();
        check();
      }
      for (let i = 0; i < 6; i++) await tick();
      beforePaint.disconnect();
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -240, bubbles: true }));
      el.scrollTop -= 240;
      for (let i = 0; i < 5; i++) await tick();
      const top = el.scrollTop;
      rows.push(answer("new", "new content ".repeat(80)));
      publish();
      for (let i = 0; i < 5; i++) await tick();
      return { gaps, hidden, drift: Math.abs(top - el.scrollTop), height: el.scrollHeight };
    });
    assert.ok(result.height > 2000);
    assert.deepEqual(
      result.hidden,
      [],
      "the newest visible message must be painted even as virtualization starts",
    );
    assert.ok(
      result.gaps.every((gap) => Math.abs(gap) <= 1),
      "unpainted space at stream tail: " + result.gaps,
    );
    assert.ok(result.drift <= 1, "reading position moved by " + result.drift + "px");
  },
);

test(
  "a reader stays on the same paragraph when a conversation becomes long and the chat panel is reopened",
  options,
  async (t) => {
    const { page, button } = await openWorkbench(t);
    const toggle = button("对话栏");
    const chat = page.locator("main .topbar-scroll-fade");
    await page.evaluate(() => {
      const { useRemoteStore, flushSync } = window.ideTest;
      window.appendReplies = (length) => {
        const rows = [...useRemoteStore.getState().rows];
        for (let n = rows.length; n < length; n++) {
          rows.push({
            key: "line-" + n,
            kind: "assistant",
            blocks: [
              {
                kind: "paragraph",
                runs: [{ text: "结果 " + n + "。" + "文件检查通过。".repeat(1 + (n % 4)) }],
              },
            ],
          });
        }
        flushSync(() => useRemoteStore.setState({ rows }));
      };
      window.appendReplies(48);
    });
    await chat.waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector("main .topbar-scroll-fade");
      return el.scrollTop > 0 && el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
    });
    const marker = chat.locator('[data-group-key="line-31"]');
    await marker.evaluate((el) => {
      el.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
      el.scrollIntoView({ block: "center" });
    });
    const settle = () =>
      page.evaluate(async () => {
        for (let i = 0; i < 8; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      });
    await settle();
    const start = (await marker.boundingBox()).y;
    const offset = () => marker.evaluateAll((nodes) => nodes[0]?.getBoundingClientRect().y ?? -1);
    await page.evaluate(() => window.appendReplies(49));
    await settle();
    const first = await offset();
    await page.evaluate(() => window.appendReplies(180));
    await settle();
    const more = await offset();
    await toggle.click();
    await chat.waitFor({ state: "hidden" });
    await page.evaluate(() => window.appendReplies(195));
    await settle();
    await toggle.click();
    await chat.waitFor();
    await settle();
    const reopened = await offset();
    assert.ok(
      [first, more, reopened].every((y) => Math.abs(y - start) <= 1),
      JSON.stringify({ start, first, more, reopened }),
    );
    await button("回到底部").click();
    await settle();
    const tail = chat.locator('[data-group-key="line-194"]');
    await tail.waitFor();
    await toggle.click();
    await chat.waitFor({ state: "hidden" });
    await page.evaluate(() => window.appendReplies(230));
    await settle();
    await toggle.click();
    await settle();
    const current = chat.locator('[data-group-key="line-229"]');
    await current.waitFor();
    assert.equal(
      await chat.evaluate((el) => Math.round(el.scrollHeight - el.scrollTop - el.clientHeight)),
      0,
    );
    await chat.evaluate((el) => {
      el.scrollTop -= 1700;
    });
    await settle();
    const gap = await chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);
    assert.ok(gap > 1000, "dragging the scroll thumb should also pause automatic following, gap=" + gap);
    const markerAtTop = () => chat.evaluate(el => {
      const top = el.getBoundingClientRect().top;
      const visible = [...el.querySelectorAll("[data-group-key]")].find(row => row.getBoundingClientRect().top >= top);
      return [visible?.dataset.groupKey, Math.round(visible?.getBoundingClientRect().top - top)];
    });
    const reading = await markerAtTop();
    await page.evaluate(() => window.appendReplies(260));
    await settle();
    assert.deepEqual(await markerAtTop(), reading, "a new reply should leave the paragraph under the thumb in place");
  },
);

test(
  "terminal profiles start independent local tabs and hiding the panel keeps their shells alive",
  options,
  async (t) => {
    const { page, button, shell } = await openWorkbench(t);
    await page.evaluate(() => {
      const { host } = window.ideTest;
      window.actions = [];
      host.addEventListener("workspace-tool", (e) => {
        const { id, action, value } = e.detail;
        if (action !== "terminal") return;
        if (value.action === "profiles")
          return value.resolve([{ kind: "powershell" }, { kind: "cmd" }, { kind: "wsl", name: "Ubuntu" }]);
        window.actions.push({ id, ...value });
        if (value.action === "open") {
          const data = new TextEncoder().encode("ready-" + value.profile?.kind + "\r\n");
          host.dispatchEvent(new CustomEvent("workspace-terminal-" + id, { detail: data.buffer }));
        }
      });
    });
    const dock = page.locator("[data-ide-terminal]");
    const choice = (name) => page.getByRole("menuitem", { name, exact: true });
    const termTab = (name) => dock.getByRole("tab", { name, exact: true });
    const launches = () => page.evaluate(() => window.actions.filter((a) => a.action === "open"));
    await button("终端").click();
    await page.waitForFunction(() => window.actions.some((a) => a.action === "open"));
    const [first] = await launches();
    assert.deepEqual(first.profile, { kind: "powershell" });
    assert.match(first.path, /long-project-path\/project$/);
    await termTab("本地").waitFor();
    const screen = dock.locator(".xterm-rows:visible");
    await screen.filter({ hasText: "ready-powershell" }).waitFor();
    const face = await screen.evaluate((el) => getComputedStyle(el).fontFamily);
    assert.match(face, /JetBrains Mono/);
    assert.equal((await dock.locator(".terminal-bar").boundingBox()).height, 41);
    await termTab("本地").click();
    assert.ok(
      await dock.evaluate((el) => el.ownerDocument.activeElement?.matches(".xterm-helper-textarea")),
      "clicking the selected tab should return keyboard input to that shell",
    );
    await button("选择终端").press("ArrowDown");
    await choice("Ubuntu").waitFor();
    assert.equal((await choice("Ubuntu").boundingBox()).height, 24);
    if (process.env.QUERYONE_IDE_SHOTS)
      await shell.screenshot({ path: process.env.QUERYONE_IDE_SHOTS + "/shells.png" });
    await shell.keyboard.press("ArrowDown");
    assert.equal(await choice("Command Prompt").evaluate((el) => el === document.activeElement), true);
    await shell.keyboard.press("Enter");
    await screen.filter({ hasText: "ready-cmd" }).waitFor();
    const second = (await launches())[1];
    assert.notEqual(first.id, second.id);
    await termTab("本地").click();
    await screen.filter({ hasText: "ready-powershell" }).waitFor();
    await shell.keyboard.type("abc");
    await page.waitForFunction(
      (id) =>
        window.actions
          .filter((a) => a.id === id && a.action === "input")
          .map((a) => a.data)
          .join("")
          .endsWith("abc"),
      first.id,
    );
    await button("隐藏终端").click();
    await dock.waitFor({ state: "hidden" });
    assert.equal(await page.evaluate(() => window.actions.some((a) => a.action === "close")), false);
    await button("终端").click();
    await screen.filter({ hasText: "ready-powershell" }).waitFor();
    assert.equal((await launches()).length, 2);
    await button("选择终端").click();
    await choice("Ubuntu").click();
    await screen.filter({ hasText: "ready-wsl" }).waitFor();
    assert.deepEqual((await launches())[2].profile, { kind: "wsl", name: "Ubuntu" });
    await page.evaluate(() => {
      const { id } = window.actions.filter((a) => a.action === "open").at(-1);
      for (const detail of [new TextEncoder().encode("WSL2 unavailable").buffer, new ArrayBuffer(0)]) {
        window.frameElement.dispatchEvent(new CustomEvent("workspace-terminal-" + id, { detail }));
      }
    });
    await button("重新打开").waitFor();
    await screen.filter({ hasText: "WSL2 unavailable" }).waitFor();
    await button("关闭 Ubuntu").click();
    await page.waitForFunction(() => window.actions.some((a) => a.action === "close"));
    await button("选择终端").click();
    await choice("设置").click();
    const settings = page.getByRole("dialog", { name: "终端设置" });
    if (process.env.QUERYONE_IDE_SHOTS)
      await shell.screenshot({ path: process.env.QUERYONE_IDE_SHOTS + "/shell-settings.png" });
    assert.equal((await settings.getByLabel("默认终端").boundingBox()).height, 28);
    await settings.getByLabel("默认终端").selectOption({ label: "Command Prompt" });
    await settings.getByLabel("字号").fill("16");
    await settings.getByRole("button", { name: "确定" }).click();
    await button("新建终端").click();
    await page.waitForFunction(() => window.actions.filter((a) => a.action === "open").length === 4);
    assert.equal((await launches()).at(-1).profile.kind, "cmd");
    assert.equal((await launches()).length, 4, "settings never restart a live shell");
    await screen.filter({ hasText: "ready-cmd" }).waitFor();
    assert.equal(await screen.evaluate((el) => getComputedStyle(el).fontSize), "16px");
    await shell.keyboard.press("Alt+F12");
    await dock.waitFor({ state: "hidden" });
    await shell.keyboard.press("Alt+F12");
    await screen.filter({ hasText: "ready-cmd" }).waitFor();
    assert.equal((await launches()).length, 4);
    await page.evaluate(() => {
      const { id } = window.actions.filter((a) => a.action === "open").at(-1);
      window.frameElement.dispatchEvent(
        new CustomEvent("workspace-terminal-" + id, { detail: new ArrayBuffer(0) }),
      );
    });
    await button("重新打开").click();
    await page.waitForFunction(() => window.actions.filter((a) => a.action === "open").length === 5);
    assert.equal((await launches()).at(-1).profile.kind, "cmd");
  },
);

test(
  "the resizable terminal spans the file tree and editor without covering chat or clipping the last row",
  options,
  async (t) => {
    const { page, shell, button } = await openWorkbench(t);
    await page.evaluate(() => {
      window.sizes = [];
      window.frameElement.addEventListener("workspace-tool", (event) => {
        const { value } = event.detail;
        if (value.action === "profiles") value.resolve([{ kind: "powershell" }]);
        if (value.rows) window.sizes.push(value.rows);
      });
    });
    await button("终端").click();
    await page.waitForFunction(() => window.sizes.length > 0);
    const dock = page.locator("[data-ide-terminal]");
    const tree = await page.locator("[data-files]").boundingBox();
    const before = await dock.boundingBox();
    assert.equal(before.x, tree.x);
    assert.ok(Math.abs(before.y - tree.y - tree.height) <= 1);
    const chat = await page.locator("main").boundingBox();
    assert.ok(Math.abs(before.x + before.width - chat.x) <= 1);
    const handle = dock.getByRole("separator", { name: "调整终端高度" });
    const bounds = await handle.boundingBox();
    await shell.mouse.move(bounds.x + 90, bounds.y + bounds.height / 2);
    await shell.mouse.down();
    await shell.mouse.move(bounds.x + 90, bounds.y + bounds.height / 2 - 130, { steps: 6 });
    await shell.mouse.up();
    const after = await dock.boundingBox();
    assert.ok(Math.abs(after.height - before.height - 130) < 2);
    await page.waitForFunction(() => window.sizes.at(-1) > window.sizes[0]);
    assert.deepEqual(await page.locator("main").boundingBox(), chat);
    const lines = await dock.locator(".xterm-rows").evaluate((el) => {
      const outer = el.closest(".terminal-screen").getBoundingClientRect();
      const rows = el.getBoundingClientRect();
      return {
        lineHeight: el.firstElementChild.getBoundingClientRect().height,
        clip: Math.max(rows.right - outer.right, rows.bottom - outer.bottom),
      };
    });
    assert.ok(lines.lineHeight >= 17 && lines.lineHeight <= 20, JSON.stringify(lines));
    assert.ok(lines.clip <= 0, JSON.stringify(lines));
    await handle.dblclick();
    assert.ok(Math.abs((await dock.boundingBox()).height - before.height) < 2);
    await button("项目对话").click();
    assert.equal(
      (await page.locator("#ide-project-conversations").boundingBox()).y,
      (await page.locator("[data-chat-tabs]").boundingBox()).y,
    );
  },
);
