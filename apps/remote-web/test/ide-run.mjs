//! Exercises real project runs, saved configurations and failing test navigation.
import test from "node:test";
import assert from "node:assert/strict";
import { project, local } from "./ide-project.mjs";

test(
  "long test output keeps the command, diagnostic and final line visible in the console",
  local,
  async (t) => {
    const p = await project(t, {
      "main.cjs": 'console.log("first diagnostic\\n" + "test log\\n".repeat(3000) + "last line");',
    });
    await p.open("main.cjs");
    await p.button("运行").click();
    const output = p.page.locator(".ide-execution[data-state=passed] .ide-output");
    await output.waitFor();
    assert.equal(await output.locator("[data-command]").count(), 1);
    assert.equal(await output.getByText("first diagnostic", { exact: true }).count(), 1);
    assert.equal(await output.getByText("last line", { exact: true }).count(), 1);
    assert.ok((await output.locator(":scope > *").count()) <= 2000);
  },
);

test("run saves the latest editor snapshot and a stopped task can immediately restart", local, async (t) => {
  const p = await project(t, { "start.js": 'console.log("running")\nsetInterval(()=>{},2000);\n' });
  await p.open("start.js");
  await p.editor.focus();
  await p.shell.keyboard.press("Control+End");
  await p.shell.keyboard.type('console.log("from edit")');
  await p.button("运行").click();
  const output = p.page.locator(".ide-output");
  await output.getByText("from edit", { exact: true }).waitFor();
  assert.match(await p.disk("start.js"), /from edit/);
  await p.capture("running");
  assert.equal((await p.page.locator(".ide-run-header").boundingBox()).height, 41);
  assert.equal(await output.evaluate((el) => getComputedStyle(el).fontSize), "14px");
  assert.match(await output.evaluate((el) => getComputedStyle(el).fontFamily), /JetBrains Mono/);
  await p.button("停止运行").click();
  await p.page.locator(".ide-execution[data-state=stopped]").waitFor();
  await p.shell.keyboard.press("Shift+F10");
  await p.page.locator(".ide-execution[data-state=running]").waitFor();
  await output.getByText("from edit", { exact: true }).waitFor();
  await p.button("停止运行").click();
  await p.page.locator(".ide-execution[data-state=stopped]").waitFor();
});

test(
  "test runner discovers a package script, preserves failure output and opens the source line",
  local,
  async (t) => {
    const p = await project(t, {
      "package.json": JSON.stringify({
        scripts: { test: "node run.cjs" },
        dependencies: { example: "1.2.3" },
      }),
      "run.cjs": 'console.error("run.cjs:2:1: assertion failed");\nprocess.exit(7);',
    });
    await p.button("运行测试").click();
    const execution = p.page.locator(".ide-execution[data-state=failed]");
    await execution.waitFor();
    assert.match(await execution.innerText(), /npm run test/);
    assert.match(await execution.innerText(), /7/);
    await p.capture("failed-tests");
    await execution.getByText(/assertion failed/).click();
    await p.editor.waitFor();
    await p.page.locator(".ide-status").getByText("2:1").waitFor();
    await p.button("运行配置").click();
    await p.button("项目依赖").click();
    await p.page.getByRole("dialog", { name: "项目依赖" }).getByText("example", { exact: true }).waitFor();
    assert.ok(!p.calls.some((c) => c.request.args?.includes("install")));
  },
);

test(
  "a TypeScript project with enums and relative imports runs without adding packages to the user's tree",
  local,
  async (t) => {
    const p = await project(t, {
      "score.ts": "export enum Score { Start=41 }\n",
      "main.ts":
        'import { Score } from "./score";\nconst points:number = Score.Start + 1;\nconsole.log(points);\n',
    });
    await p.open("main.ts");
    await p.button("运行").click();
    await p.page.waitForFunction(() =>
      ["passed", "failed"].includes(document.querySelector(".ide-execution")?.dataset.state),
    );
    const panel = p.page.locator(".ide-execution");
    assert.equal(await panel.getAttribute("data-state"), "passed", await panel.innerText());
    assert.match(await panel.innerText(), /\b42\b/);
    assert.deepEqual((await p.page.evaluate(() => window.listProject())).map((entry) => entry.path).sort(), [
      "main.ts",
      "score.ts",
    ]);
  },
);

test(
  "only changed project metadata refreshes run profiles while Agent edits source files",
  local,
  async (t) => {
    const p = await project(t, { "file.txt": "start", "package.json": '{"scripts":{"test":"node --test"}}' });
    await p.open("file.txt");
    const count = () => p.calls.filter((c) => c.request.type === "project").length;
    const before = count();
    await p.write("file.txt", "updated by Agent");
    await p.editor.getByText("updated by Agent").waitFor();
    assert.equal(count(), before);
    await p.write("package.json", '{"scripts":{"deploy":"echo done"}}');
    await p.button("运行配置").click();
    await p.button("npm run deploy").waitFor();
    assert.ok(count() > before);
  },
);

test(
  "opening a nested file runs its own package tests and links failures back to the nested source",
  local,
  async (t) => {
    const p = await project(t, {
      "package.json": JSON.stringify({ scripts: { test: "echo wrong-package" } }),
      "apps/web/package.json": JSON.stringify({
        scripts: { test: "node src/start.js" },
        dependencies: { nested: "1.0.0" },
      }),
      "apps/web/src/start.js": 'console.log("src/fail.test.js:2:1: nested-test-failed");\nprocess.exit(9);',
      "apps/web/src/fail.test.js": "// failing example\nfalse",
    });
    for (const name of ["apps", "web", "src"]) await p.tree.getByText(name, { exact: true }).click();
    await p.open("start.js");
    await p.button("运行测试").click();
    await p.page.locator(".ide-execution[data-state=failed]").waitFor();
    const log = p.page.locator(".ide-output");
    assert.doesNotMatch(await log.innerText(), /wrong-package/);
    await log.getByText(/nested-test-failed/).click();
    await p.editor.getByText("false", { exact: true }).waitFor();
    await p.page.locator(".ide-status").getByText("2:1").waitFor();
    await p.button("运行配置").click();
    await p.button("项目依赖").click();
    await p.page.getByRole("dialog").getByText("nested", { exact: true }).waitFor();
  },
);

test("custom run profiles preserve quoted argument boundaries and survive IDE exit", local, async (t) => {
  const p = await project(t, { "args.js": 'console.log(process.argv[2]+" "+process.argv.length)' });
  await p.button("运行配置").click();
  await p.button("编辑运行配置").click();
  await p.page.getByLabel("配置名称").fill("My CLI");
  await p.page.getByLabel("可执行文件").fill("node");
  await p.page.getByLabel("参数，每行一个").fill("args.js\nhello there");
  await p.button("保存配置").click();
  await p.page.evaluate(() => window.renderIde("second"));
  await p.page.getByText("My CLI", { exact: true }).first().waitFor();
  await p.button("运行").click();
  await p.page.locator(".ide-execution[data-state=passed]").waitFor();
  assert.match(await p.page.locator(".ide-output").innerText(), /hello there 3/);
});

test("untrusted projects never start a script or silently install dependencies", local, async (t) => {
  const p = await project(t, { "run.py": "print('ok')\n" }, { trusted: false });
  await p.open("run.py");
  await p.button("运行").click();
  await p.page
    .getByRole("dialog")
    .getByText(/项目脚本|脚本/)
    .first()
    .waitFor();
  assert.ok(!p.calls.some((c) => c.request.type === "run" || c.request.type === "service"));
});

test("revoking trust stops an active program and prevents automatic restart on reopen", local, async (t) => {
  const p = await project(t, { "app.js": "setInterval(()=>{},2000)\n" });
  await p.open("app.js");
  await p.button("运行").click();
  await p.page.locator(".ide-execution[data-state=running]").waitFor();
  const job = p.calls.find((c) => c.request.type === "run");
  assert.ok(job);
  await p.button("语言服务").click();
  await p.button("撤销项目信任").click();
  await p.button("信任项目并启用").waitFor();
  await p.button("停止运行").waitFor({ state: "detached", timeout: 3000 });
  assert.ok(p.calls.some((c) => c.id === job.id && c.request.type === "stop"));
  const started = () => p.calls.filter((c) => ["run", "service"].includes(c.request.type)).length;
  const before = started();
  await p.page.evaluate(() => {
    const call = window.callProject;
    window.callProject = (data) => (data.request.type === "project" ? new Promise(() => {}) : call(data));
    window.renderIde("reopened");
  });
  await p.button("信任项目并启用").waitFor();
  await p.editor.focus();
  await p.shell.keyboard.press("Shift+F10");
  await p.page.getByRole("dialog").waitFor({ timeout: 2400 });
  assert.equal(started(), before);
});

test("the dependency panel switches manifests without running any installer", local, async (t) => {
  const p = await project(t, {
    "Cargo.toml": '[package]\nname="app"\nversion="0.1.0"\n[dev-dependencies]\nrand = "0.8"',
    "pyproject.toml": '[project]\nname="app"\nversion="0.1.0"\ndependencies=["requests>=2"]',
    "go.mod": "module example.test/demo\nrequire example.test/math v1.0.0\n",
  });
  await p.button("运行配置").click();
  await p.button("项目依赖").click();
  const dialog = p.page.getByRole("dialog");
  await dialog.getByText("rand", { exact: true }).waitFor({ timeout: 2500 });
  await dialog.getByText("dev", { exact: true }).waitFor();
  await p.button("go").click();
  await dialog.getByText("example.test/math", { exact: true }).waitFor();
  await p.button("python").click();
  await dialog.getByText("requests", { exact: true }).waitFor();
  await dialog.getByText(">=2", { exact: true }).waitFor();
  assert.equal(await dialog.getByText("rand", { exact: true }).count(), 0);
  await p.button("移除 requests").click({ timeout: 2500 });
  await dialog.getByText("python -m pip uninstall -y requests", { exact: true }).waitFor();
  await p.button("取消移除").click();
  await dialog.getByText("python -m pip uninstall -y requests", { exact: true }).waitFor({ state: "hidden" });
  assert.ok(!p.calls.some((c) => c.request.type === "run" || c.request.type === "setup"));
  await p.capture("dependencies");
});
