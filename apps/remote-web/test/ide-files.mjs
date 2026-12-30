//! Checks project-wide refactoring, restored editor locations and Agent writes in a real workspace.
import test from "node:test";
import assert from "node:assert/strict";
import { project, local } from "./ide-project.mjs";

test("a chat image in a gitignored build folder opens in the desktop IDE without a remote directory error", local, async (t) => {
  const file = "snaka2/.creator/temp/meadow/tuned/e-far2.png";
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
  const second = file.replace("e-far2.png", "g-walkway.png");
  const { page, root, calls } = await project(t, {
    [file]: Buffer.from(png, "base64"),
    [second]: Buffer.from(png, "base64"),
    "snaka2/.creator/.gitignore": "temp/\n",
  });
  await page.evaluate(async ({ root, file, second, png }) => {
    const { host, createElement: h, createRoot, useRemoteStore } = window.ideTest;
    const { MessagesTimeline } = await import("/src/components/chat/MessagesTimeline.tsx");
    window.previews = [];
    host.addEventListener("workspace-tool", ({ detail: { action, value } }) => {
      if (action !== "preview") return;
      const path = value.path.replaceAll("\\", "/");
      window.previews.push(path);
      const preview = { contentType: "image/png", bodyBase64: png };
      const base = root.replaceAll("\\", "/") + "/";
      if ([base + file, base + second].includes(path)) return value.resolve(preview);
      if (path !== base + "temp/gone.png") return value.resolve(null);
      // The generator creates the file, writes its header and finally completes the PNG.
      switch (window.imageState) {
        case "empty": return value.resolve({ contentType: "text/plain", bodyBase64: "" });
        case "partial": return value.resolve({ ...preview, bodyBase64: png.slice(0, 12) });
        case "complete": return value.resolve(preview);
        default: return value.resolve(null);
      }
    });
    useRemoteStore.setState({ rows: [
      { key:"image", kind:"tool", tool:{ kind:"tool", title:"view_image", path: root + "/" + file } },
      { key:"next", kind:"tool", tool:{ kind:"read", title:"Read", path: second } },
      { key:"gone", kind:"tool", tool:{ kind:"tool", title:"GenerateImage", path: "temp/gone.png" } },
    ] });
    createRoot(document.querySelector("main")).render(h(MessagesTimeline));
  }, { root, file, second, png });
  const main = page.locator("main");
  await main.getByRole("button", {name: /3 个执行步骤/}).click();
  assert.equal(await main.getByRole("img", { name: "图片", exact: true }).count(), 3);
  await main.getByRole("button", {name:"e-far2.png"}).click();
  const image = page.locator('img[alt$="e-far2.png"]');
  await image.or(page.getByText("无法预览此文件")).first().waitFor();
  assert.deepEqual(await page.evaluate(() => window.commands.filter(cmd => cmd.type === "project_preview")), []);
  assert.equal(await image.evaluate(async el => { await el.decode(); return el.naturalWidth; }), 1);
  assert.equal(calls.some(({ request }) => request.type === "read" && request.path === file), false, "an image does not go through the text editor");
  assert.deepEqual(await page.evaluate(() => window.previews), [root.replaceAll("\\","/") + "/" + file]);
  await main.getByRole("button", {name:"g-walkway.png"}).click();
  await page.locator('img[alt$="g-walkway.png"]').evaluate(el => el.decode());
  assert.equal(await image.count(), 0);
  await main.getByRole("button", {name:"gone.png"}).click();
  await page.getByText("无法预览此文件").waitFor();
  assert.equal(await page.evaluate(() => window.commands.some(cmd => cmd.type === "project_preview")), false);
  assert.equal(await image.count(), 0, "a missing image must not show the previous file");
  const retry = page.getByRole("button", { name: "重试", exact: true });
  for (const state of ["empty", "partial"]) {
    await page.evaluate(value => window.imageState = value, state);
    await retry.click();
    await page.waitForFunction(n => window.previews.length === n, state === "empty" ? 4 : 5);
    await retry.waitFor({ timeout: 2500 });
  }
  await page.evaluate(() => window.imageState = "complete");
  await retry.click();
  await page.locator('img[alt$="gone.png"]').evaluate(el => el.decode());
  assert.equal(await page.getByText("无法预览此文件").count(), 0);
  assert.equal(await page.evaluate(() => window.commands.some(cmd => cmd.type === "project_preview")), false);
});

test("chat work log opens exact file changes, groups reads and keeps terminal and MCP details accessible", local, async (t) => {
  const content = Array.from({ length: 140 }, (_, i) => "const line" + (i + 1) + " = true;");
  const p = await project(t, { "server.js": content.join("\n"), "notes.txt": "a\nb\n" }, {width: 1080});
  const {page, shell, capture, editor} = p;
  await page.evaluate(async ({ content, root }) => {
    const { createElement: h, createRoot, useRemoteStore } = window.ideTest;
    const { MessagesTimeline } = await import("/src/components/chat/MessagesTimeline.tsx");
    const mount = document.querySelector("main");
    mount.classList.add("flex","flex-col","min-h-0");
    const patch = "@@ -102,2 +102,10 @@\n " + content[101] + "\n-old\n" +
      content.slice(102,111).map(line=>"+"+line).join("\n") + "\n";
    useRemoteStore.setState({rows: [
      {kind:"human",key:"p",text:"请检查服务端的改动和运行结果。"},
      {kind:"tool",key:"a",tool:{kind:"read",title:"Read",path:"server.js"}},
      {kind:"tool",key:"b",tool:{kind:"search",title:"Grep",detail:"buildVersion"}},
      {kind:"tool",key:"c",tool:{kind:"mcp",title:"lookup",detail:"docs",output:"MCP result"}},
      {kind:"tool",key:"e",tool:{kind:"edit",title:"server.js",path:"server.js",changes:[
        {path:root + "/server.js",diff:patch},
        {path:"notes.txt",diff:"@@ -1,1 +1,2 @@\n a\n+"+"long output ".repeat(15)+"\n"}
      ]}},
      {kind:"tool",key:"s",workSeconds:57,tool:{kind:"run",title:"Run",command:"npm run check",output:"preparing\none\ntwo\nthree\nfour\nfive\nall checks passed"}},
      {kind:"assistant",key:"done",blocks:[{kind:"paragraph",runs:[{style:"strong",text:"验证通过。 "},{style:"code",text:"server.js:77"},{text:" 已检查。"}]}]},
    ]});
    createRoot(mount).render(h(MessagesTimeline));
  }, {content,root:p.root});
  const main = page.locator("main");
  const summary = main.getByRole("button", {name:/本轮用时 57s/});
  await summary.waitFor();
  assert.equal(await summary.getAttribute("aria-expanded"), "false");
  const mcp = summary.getByRole("img", {name:"MCP"});
  await mcp.waitFor();
  assert.ok(await mcp.evaluate(async el => {
    const img = new Image();
    img.src = getComputedStyle(el).maskImage.match(/url\(["']?([^"')]+)/)?.[1] ?? "";
    await img.decode();
    return img.naturalWidth > 0;
  }));
  await summary.click();
  await main.getByText("MCP result",{exact:true}).waitFor({state:"hidden"});
  await main.getByRole("button", {name:/docs.*lookup/}).click();
  await main.getByText("MCP result",{exact:true}).waitFor();
  const short = main.getByRole("group", {name:"notes.txt"}).locator(".change-lines");
  assert.equal(await short.evaluate(el => el.scrollWidth > el.clientWidth && getComputedStyle(el).overflowX === "auto"), true);
  await main.getByText(/读取 1 个文件.*搜索 1 次/).click();
  await main.getByText("buildVersion", {exact:true}).waitFor();
  await main.getByText(/读取 1 个文件.*搜索 1 次/).click();
  const card = main.getByRole("group", {name:/server\.js/});
  assert.equal(await card.getByText("+9",{exact:true}).count(),1);
  assert.equal(await card.getByText("−1",{exact:true}).count(),1);
  assert.equal(await card.getByText("111",{exact:true}).count(),0);
  await card.getByRole("button",{ name:"展开差异" }).click();
  await card.getByText("111",{exact:true}).waitFor();
  await card.getByRole("button",{ name:"收起差异" }).click();
  await main.getByText("all checks passed",{exact:false}).waitFor();
  await main.getByRole("button",{name:/npm run check/}).click();
  await main.getByText(/preparing/).waitFor();
  assert.equal((await main.innerText()).match(/npm run check/g)?.length, 1, "a short command is visible once");
  await card.getByRole("button",{name:/server\.js/}).first().click();
  await editor.waitFor();
  await page.getByText("103:1", {exact:true}).waitFor();
  await page.getByText("历史改动", {exact:true}).waitFor();
  await editor.locator(".cm-deletedChunk").getByText("old", {exact:true}).waitFor();
  assert.equal(await editor.locator(".cm-changedLine").count(), 9);
  assert.equal(await p.button("撤销全部").count(),0);
  assert.equal(await p.button("接受这处修改").count(),0);
  assert.equal(await p.disk("server.js"), content.join("\n"));
  const fits = () => main.evaluate(el => [...el.querySelectorAll(".topbar-scroll-fade,[data-group-key]")].every(row=>row.scrollWidth <= row.clientWidth + 1));
  assert.equal(await fits(), true);
  await capture("chat-work-log");
  await shell.setViewportSize({ width: 1580, height: 960 });
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.waitForTimeout(260);
  assert.equal(await fits(), true);
  await capture("chat-work-log-dark");
  await p.button("关闭对比").click();
  await editor.locator(".cm-deletedChunk").waitFor({state:"hidden"});
  await main.getByRole("link", { name:"server.js:77" }).click({timeout:2000});
  await page.getByText("77:1", {exact:true}).waitFor();
  await card.getByRole("button",{name:/server\.js/}).first().click();
  await page.getByText("103:1", {exact:true}).waitFor();
  await p.button("关闭对比").click();
  await editor.focus();
  await shell.keyboard.press("Home");
  await shell.keyboard.type("mine");
  await card.getByRole("button",{name:/server\.js/}).first().click();
  await page.getByText("103:1", {exact:true}).waitFor();
  assert.equal(await page.getByText("历史改动", {exact:true}).count(), 0);
  assert.match(await editor.innerText(), /mineconst line103/);
  assert.equal(await p.disk("server.js"), content.join("\n"));
  await summary.click();
  await card.waitFor({state:"hidden"});
  assert.equal(await summary.getAttribute("aria-expanded"), "false");
});

test("Tab inserts four spaces at the caret and Enter indents a new JavaScript block by the same width", local, async (t) => {
  const p = await project(t, { "main.js": "if (ready) {}" });
  await p.open("main.js");
  await p.editor.focus();
  const press = (key) => p.shell.keyboard.press(key);
  await press("Control+End");
  await press("ArrowLeft");
  await press("Enter");
  assert.deepEqual(await p.editor.locator(".cm-line").allTextContents(), ["if (ready) {", "    ", "}"]);
  await press("Control+z");
  await press("Tab");
  assert.equal(await p.editor.textContent(), "if (ready) {    }");
});

test("Tab adds four spaces even after a one-space line, and Shift+Tab restores the selection", local, async (t) => {
  const source = "first\r\n second\r\n  third";
  const p = await project(t, { "notes.txt": source });
  await p.open("notes.txt");
  await p.editor.focus();
  const press = (key) => p.shell.keyboard.press(key);
  const lines = () => p.editor.locator(".cm-line").allTextContents();
  await press("Control+a");
  await press("Tab");
  assert.deepEqual(await lines(), ["    first", "     second", "      third"]);
  await press("Shift+Tab");
  assert.deepEqual(await lines(), source.split("\r\n"));
  await press("Control+Home");
  await press("Tab");
  await p.page.locator(".ide-status").getByText("4 个空格", { exact: true }).waitFor();
  await p.page.locator(".ide-status").getByText("1:5", { exact: true }).waitFor();
  await press("Control+s");
  await p.button("保存全部").waitFor({ state: "hidden" });
  assert.equal(await p.disk("notes.txt"), "    " + source);
});

test(
  "opening a project again restores the active tab, cursor and other tabs without persisting source text",
  local,
  async (t) => {
    const { open, page, editor, shell } = await project(t, {
      "a.txt": "private first file",
      "b.txt": "private second file",
    });
    await open("a.txt");
    await open("b.txt");
    await editor.focus();
    await shell.keyboard.press("Control+Home");
    await shell.keyboard.press("ArrowRight");
    await shell.keyboard.press("ArrowRight");
    await page.locator(".ide-status").getByText("1:3").waitFor();
    await page.evaluate(() => window.renderIde("second"));
    await editor.getByText("private second file").waitFor();
    await page.locator(".ide-status").getByText("1:3").waitFor();
    assert.ok(!JSON.stringify(await page.evaluate(() => ({ ...localStorage }))).includes("private"));
    await page.locator(".ide-workbench").getByText("a.txt", { exact: true }).click();
    await editor.getByText("private first file").waitFor();
  },
);

test(
  "an Agent write arriving during save acknowledgement is still reviewed after that save",
  local,
  async (t) => {
    const p = await project(t, { "main.txt": "base" });
    await p.open("main.txt");
    await p.page.evaluate(() => {
      const save = window.projectSave;
      window.projectSave = async (params) => {
        const ok = await save(params);
        await new Promise((done) => {
          window.finishSave = done;
        });
        return ok;
      };
      const deliver = window.deliver;
      window.deliver = (id, event) => {
        deliver(id, event);
        if (event.type === "files" && event.paths.includes("main.txt")) window.notified = true;
      };
    });
    await p.editor.focus();
    await p.shell.keyboard.press("Control+End");
    await p.shell.keyboard.type("-mine");
    await p.shell.keyboard.press("Control+s");
    await p.page.waitForFunction(() => window.finishSave);
    assert.equal(await p.disk("main.txt"), "base-mine");
    await p.write("main.txt", "base-mine-agent");
    await p.page.waitForFunction(() => window.notified);
    await p.page.evaluate(() => window.finishSave());
    await p.button("接受全部").waitFor({ timeout: 2600 });
    assert.match(await p.editor.innerText(), /base-mine-agent/);
    assert.equal(await p.disk("main.txt"), "base-mine-agent");
  },
);

test(
  "fast editing coalesces cursor persistence and still restores the last position on immediate exit",
  local,
  async (t) => {
    const p = await project(t, { "doc.txt": "0123456789".repeat(8) });
    await p.open("doc.txt");
    await p.editor.focus();
    await p.page.evaluate(() => {
      const write = Storage.prototype.setItem;
      window.writes = 0;
      Storage.prototype.setItem = function (key, value) {
        if (key.startsWith("ide.tabs:")) window.writes++;
        return write.call(this, key, value);
      };
    });
    await p.shell.keyboard.press("Control+Home");
    for (let i = 0; i < 16; i++) await p.shell.keyboard.press("ArrowRight");
    assert.ok((await p.page.evaluate(() => window.writes)) < 5);
    await p.page.evaluate(() => window.renderIde("after-move"));
    await p.page.locator(".ide-status").getByText("1:17").waitFor();
  },
);

test("a disk change refreshes clean tabs but conflicts leave my unsaved text intact", local, async (t) => {
  const { open, page, editor, shell, write, disk, button, capture } = await project(t, {
    "a.txt": "before\n",
  });
  await open("a.txt");
  await write("a.txt", "after\n");
  await button("接受全部").waitFor();
  await capture("changes");
  assert.match(await editor.innerText(), /after/);
  await button("接受全部").click();
  await editor.focus();
  await shell.keyboard.press("Control+Home");
  await shell.keyboard.insertText("my ");
  await write("a.txt", "another\n");
  await button("保留我的修改").waitFor();
  assert.match(await editor.innerText(), /my after/);
  assert.equal(await disk("a.txt"), "another\n");
  await button("使用磁盘版本").click();
  await page.locator(".cm-content").getByText("another", { exact: true }).waitFor();
});

test("individual Agent changes can be kept and rejected in different parts of one file", local, async (t) => {
  const { open, page, shell, editor, button, write, disk } = await project(t, {
    "a.txt": "one\n2\n3\n4\n5\n6\n7\neight\n",
  });
  await open("a.txt");
  await write("a.txt", "first\n2\n3\n4\n5\n6\n7\nlast\n");
  await button("下一处修改").click();
  await page.getByText("8:1", {exact:true}).waitFor();
  await button("上一处修改").click();
  await page.getByText("1:1", {exact:true}).waitFor();
  await button("接受这处修改").first().click();
  await button("拒绝这处修改").click();
  await button("接受全部").waitFor({ state: "hidden" });
  assert.match(await editor.innerText(), /first[\s\S]+eight/);
  await editor.focus();
  await shell.keyboard.press("Control+s");
  await button("保存全部").waitFor({ state: "hidden" });
  assert.equal(await disk("a.txt"), "first\n2\n3\n4\n5\n6\n7\neight\n");
});

test("closing a long-running replace preview never reopens it once file reads finish", local, async (t) => {
  const p = await project(t, { "index.txt": "apple", "next.txt": "apple" });
  await p.open("index.txt");
  await p.page.evaluate(() => {
    const invoke = window.callProject;
    window.callProject = async (command) => {
      if (command.request.type === "read" && command.request.path === "next.txt")
        await new Promise((done) => {
          window.unblockRead = done;
        });
      return invoke(command);
    };
  });
  await p.editor.focus();
  await p.shell.keyboard.press("Control+Shift+r");
  await p.page.getByPlaceholder("在项目中查找").fill("apple");
  await p.page.getByPlaceholder("替换为").fill("banana");
  await p.button("预览修改").click();
  await p.page.waitForFunction(() => !!window.unblockRead);
  await p.shell.keyboard.press("Escape");
  await p.page.getByRole("dialog").waitFor({ state: "hidden" });
  await p.page.evaluate(() => window.unblockRead());
  await p.shell.waitForTimeout(240);
  assert.equal(await p.page.getByRole("dialog").count(), 0);
  assert.equal(await p.disk("next.txt"), "apple");
});

test(
  "project replace includes a dirty tab, previews changes and saves all files only on request",
  local,
  async (t) => {
    const { open, page, editor, shell, button, disk, capture } = await project(t, {
      "a.txt": "first",
      "b.txt": "🌏score()\r\n",
      "node_modules/b.txt": "score",
    });
    await open("a.txt");
    await editor.focus();
    await shell.keyboard.press("Control+End");
    await shell.keyboard.insertText(" score");
    await shell.keyboard.press("Control+Shift+r");
    await page.getByPlaceholder("在项目中查找").fill("score");
    await page.getByPlaceholder("替换为").fill("count");
    await button("预览修改").click();
    await button("应用到编辑器").waitFor();
    await capture("replace-preview");
    assert.equal(await disk("b.txt"), "🌏score()\r\n");
    await button("应用到编辑器").click();
    await editor.getByText(/count/).waitFor();
    await page.getByRole("dialog").waitFor({ state: "hidden" });
    assert.equal(await disk("a.txt"), "first");
    assert.equal(await editor.evaluate((node) => node.ownerDocument.activeElement === node), true);
    await shell.keyboard.press("Control+Shift+s");
    await button("保存全部").waitFor({ state: "hidden" });
    assert.equal(await disk("a.txt"), "first count");
    assert.equal(await disk("b.txt"), "🌏count()\r\n");
    assert.equal(await disk("node_modules/b.txt"), "score");
  },
);
