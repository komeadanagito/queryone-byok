//! Stops real programs at editor breakpoints and inspects their runtime state over DAP.
import test from "node:test";
import assert from "node:assert/strict";
import { project, local } from "./ide-project.mjs";

test("an unsuccessful debuggee exit shows the code and offers Agent repair", local, async (t) => {
  const p = await project(t, { "main.py": 'print("invalid input")\nraise SystemExit(9)\n' });
  await p.open("main.py");
  await p.button("调试").click();
  await p.page.waitForFunction(() =>
    ["failed", "finished"].includes(document.querySelector(".ide-debug")?.dataset.state),
  );
  const panel = p.page.locator(".ide-debug");
  assert.match(await panel.innerText(), /main\.py/);
  assert.equal(await panel.getAttribute("data-state"), "failed", await panel.innerText());
  assert.match(await panel.innerText(), /9/);
  assert.equal(await panel.getByRole("button", { name: "发送给 Agent 修复" }).count(), 1);
});

test(
  "a breakpoint in an imported file keeps the original entry point for another debugging run",
  local,
  async (t) => {
    const p = await project(t, {
      "main.cjs": 'const award = require("./score.cjs");\nconsole.log(award(40));\n',
      "score.cjs": "module.exports = function award(points) {\n  points += 2;\n  return points;\n}\n",
    });
    await p.open("score.cjs");
    const bp = p.page.locator('.ide-breakpoints [data-line="2"]');
    await bp.click();
    await p.open("main.cjs");
    const panel = p.page.locator(".ide-debug");
    const paused = panel.locator(".ide-frames").getByText("score.cjs:2");
    await p.button("调试").click();
    await paused.waitFor();
    await p.page.locator(".ide-status").getByText("score.cjs", { exact: true }).waitFor();
    const target = await p.button("运行配置").getAttribute("title");
    const binding = await bp.getAttribute("data-verified");
    await p.button("继续执行").click();
    await p.page.locator(".ide-debug[data-state=finished]").waitFor();
    const consoleText = await panel.innerText();
    assert.deepEqual(
      {
        target,
        binding,
        provisional: consoleText.includes("breakpoint.provisionalBreakpoint"),
        rerun: await p.button("重新调试").count(),
      },
      { target: "main.cjs", binding: "true", provisional: false, rerun: 1 },
    );
    assert.equal(await bp.getAttribute("data-verified"), null);
    await p.button("重新调试").click();
    await paused.waitFor();
    await p.button("停止运行").click();
    await p.page.locator(".ide-debug[data-state=finished]").waitFor();
  },
);

const samples = [
  ["Python", "hello.py", "value = 41\nvalue += 1\nprint(value)\n", 2],
  ["Node", "hello.cjs", "let value = 41;\nvalue += 1;\nconsole.log(value);\n", 2],
  [
    "TypeScript",
    "hello.ts",
    "enum Score { Initial=41 }\nlet value: number = Score.Initial;\nvalue += 1;\nconsole.log(value);\n",
    3,
  ],
  [
    "C++",
    "hello.cpp",
    '#include <cstdio>\nint main() {\n  int value = 41;\n  value += 1;\n  printf("%d\\n",value);\n  return 0;\n}\n',
    4,
  ],
  [
    "Rust",
    "hello.rs",
    'fn main() {\n    let mut value = 41;\n    value += 1;\n    println!("{}",value);\n}\n',
    3,
  ],
  [
    "Go",
    "hello.go",
    'package main\nimport "fmt"\nfunc main() {\n  value := 41\n  value += 1\n  fmt.Println(value)\n}\n',
    5,
  ],
];
for (const [language, path, source, line] of samples) {
  test(
    language + " stops on the gutter breakpoint, inspects a frame, evaluates and continues",
    local,
    async (t) => {
      const p = await project(t, { [path]: source });
      p.shell.setDefaultTimeout(30000);
      await p.open(path);
      const breakpoint = p.page.locator('.ide-breakpoints [data-line="' + line + '"]');
      await breakpoint.click({ timeout: 2800 });
      assert.equal(await breakpoint.getAttribute("data-active"), "true");
      await p.button("调试").click();
      const panel = p.page.locator(".ide-debug");
      await panel.waitFor({ timeout: 4000 });
      try {
        await p.page.waitForFunction(() =>
          ["paused", "failed", "finished"].includes(document.querySelector(".ide-debug")?.dataset.state),
        );
        assert.equal(await panel.getAttribute("data-state"), "paused", await panel.innerText());
        await panel
          .locator(".ide-frames")
          .getByText(new RegExp(path + ":" + line))
          .first()
          .waitFor();
        await panel.locator(".ide-variables").getByText("value", { exact: true }).first().waitFor();
        await panel.locator(".ide-variables").getByText("41", { exact: true }).first().waitFor();
        const watch = panel.getByPlaceholder("添加监视表达式");
        await watch.fill("value + 1");
        await watch.press("Enter");
        await panel.locator(".ide-watches").getByText("42", { exact: true }).first().waitFor();
        await p.capture("debug-" + language);
        assert.equal((await panel.locator(".ide-run-header").boundingBox()).height, 41);
        assert.equal((await panel.locator(".ide-frames button").first().boundingBox()).height, 24);
        assert.match(
          await panel.locator(".ide-variables").evaluate((el) => getComputedStyle(el).fontFamily),
          /JetBrains Mono/,
        );
        await p.button("单步跳过").click();
        await panel.locator(".ide-variables").getByText("42", { exact: true }).first().waitFor();
        await panel.locator(".ide-watches").getByText("43", { exact: true }).first().waitFor();
        await p.button("调试控制台").click();
        const repl = panel.getByPlaceholder("求值或执行表达式");
        await repl.fill("value + 5");
        await repl.press("Enter");
        await panel
          .locator(".ide-output")
          .getByText(/(?:^|=\s*)47$/)
          .first()
          .waitFor();
        await p.button("继续执行").click();
        await p.page.locator(".ide-debug[data-state=finished]").waitFor();
        assert.equal(
          await p.page.locator(".cm-lsp-message").count(),
          0,
          "language service notices must not stack above the source",
        );
      } catch (err) {
        console.error("debugger output", await panel.innerText());
        await p.capture("debug-failure-" + language);
        throw err;
      }
    },
  );
}
test(
  "breakpoints follow inserted lines and can be toggled from the keyboard after reopening",
  local,
  async (t) => {
    const p = await project(t, { "code.py": "x = 2\nprint(x)\n" });
    await p.open("code.py");
    await p.editor.focus();
    await p.shell.keyboard.press("Control+Home");
    await p.shell.keyboard.press("ArrowDown");
    await p.shell.keyboard.press("F9");
    const active = p.page.locator('.ide-breakpoints [data-active="true"]');
    assert.equal(await active.getAttribute("data-line", { timeout: 3200 }), "2");
    await p.shell.keyboard.press("Control+Home");
    await p.shell.keyboard.press("Enter");
    await p.button("保存全部").click();
    await p.button("保存全部").waitFor({ state: "hidden" });
    await p.page.evaluate(() => window.renderIde("second"));
    await p.editor.waitFor();
    assert.equal(await active.getAttribute("data-line"), "3");
    await active.click();
    await active.waitFor({ state: "hidden" });
  },
);

test(
  "stepping between frames, pausing a loop and restarting creates a fresh inspection",
  local,
  async (t) => {
    const p = await project(t, {
      "counter.py":
        "import time\ndef inc(n):\n    result=n+1\n    return result\nvalue=41\nvalue=inc(value)\nprint('loop',value,flush=True)\nwhile True: time.sleep(0.05)\n",
    });
    const errors = [];
    p.shell.on("pageerror", (error) => errors.push(error.message));
    await p.open("counter.py");
    await p.page.locator('.ide-breakpoints [data-line="6"]').click();
    const panel = p.page.locator(".ide-debug");
    const frame = panel.locator('.ide-frames button[aria-pressed="true"]');
    const locals = panel.locator(".ide-variables");
    await p.button("调试").click();
    await frame.getByText("counter.py:6").waitFor();
    await p.button("单步进入").click();
    await frame.getByText("counter.py:3").waitFor();
    await locals.getByText("n", { exact: true }).waitFor();
    await panel.locator(".ide-frames").getByText("counter.py:6").click();
    await locals.getByText("value", { exact: true }).waitFor();
    await panel.locator(".ide-frames").getByText("counter.py:3").click();
    await locals.getByText("n", { exact: true }).waitFor();
    await p.button("单步跳出").click();
    await frame.getByText(/counter\.py:[67]/).waitFor();
    await p.button("继续执行").click();
    await panel.getByText("loop 42").waitFor();
    await p.button("暂停执行").click();
    await frame.getByText("counter.py:8").waitFor();
    await locals.getByText("42", { exact: true }).first().waitFor();
    await p.button("停止运行").click();
    await p.page.locator(".ide-debug[data-state=finished]").waitFor();
    await p.button("调试").click();
    await frame.getByText("counter.py:6").waitFor();
    await locals.getByText("41", { exact: true }).first().waitFor();
    assert.equal(await panel.getByText("loop 42").count(), 0);
    await p.button("停止运行").click();
    await p.page.locator(".ide-debug[data-state=finished]").waitFor();
    assert.deepEqual(errors, []);
  },
);

test("debugging a Go module includes functions from adjacent source files", local, async (t) => {
  const p = await project(t, {
    "go.mod": "module example.test/local\n\ngo 1.22\n",
    "main.go": 'package main\nimport "fmt"\nfunc main(){\n  n:=calculate()\n  fmt.Println(n)\n}\n',
    "other.go": "package main\nfunc calculate() int {return 42}\n",
  });
  await p.open("main.go");
  await p.page.locator('.ide-breakpoints [data-line="5"]').click();
  await p.button("调试").click();
  const panel = p.page.locator(".ide-debug");
  await p.page.waitForFunction(() =>
    ["paused", "failed", "finished"].includes(document.querySelector(".ide-debug")?.dataset.state),
  );
  assert.equal(await panel.getAttribute("data-state"), "paused", await panel.innerText());
  await panel.locator(".ide-variables").getByText("42", { exact: true }).first().waitFor();
  await p.button("继续执行").click();
  await p.page.locator(".ide-debug[data-state=finished]").waitFor();
});

test("debugging a Cargo binary does not give the executable the cargo subcommand", local, async (t) => {
  const p = await project(t, {
    "Cargo.toml": '[package]\nname = "example"\nversion = "0.1.0"\nedition = "2021"\n',
    "src/main.rs": 'fn main() {\n    let count = std::env::args().count();\n    println!("{}",count);\n}\n',
  });
  await p.tree.getByText("src", { exact: true }).click();
  await p.open("main.rs");
  await p.page.locator('.ide-breakpoints [data-line="3"]').click();
  await p.button("调试").click();
  const panel = p.page.locator(".ide-debug");
  await p.page.waitForFunction(() =>
    ["paused", "failed", "finished"].includes(document.querySelector(".ide-debug")?.dataset.state),
  );
  assert.equal(await panel.getAttribute("data-state"), "paused", await panel.innerText());
  await panel.locator(".ide-variables").getByText("count", { exact: true }).first().waitFor();
  assert.match(await panel.locator(".ide-variables").innerText(), /count\s*=\s*1\b/);
  // A single println! macro contains multiple LLDB breakpoint locations.
  await p.page.locator('.ide-breakpoints [data-line="3"]').click();
  await p.page.locator('.ide-breakpoints [data-active="true"]').waitFor({ state: "detached" });
  await p.button("继续执行").click();
  await p.page.locator(".ide-debug[data-state=finished]").waitFor();
});

test(
  "a failed debug build can be sent to the Agent without suggesting a debugger install",
  local,
  async (t) => {
    const p = await project(t, { "broken.rs": "fn main() { missing_symbol(); }" });
    await p.open("broken.rs");
    await p.button("调试").click();
    const panel = p.page.locator(".ide-debug[data-state=failed]");
    await panel.waitFor();
    assert.match(await panel.innerText(), /missing_symbol/);
    assert.equal(await p.button("安装调试工具").count(), 0);
    await p.button("发送给 Agent 修复").click({ timeout: 3000 });
    await p.page.waitForFunction(() => JSON.stringify(window.commands).includes("missing_symbol"));
  },
);

test("revoking trust detaches the paused debugger and clears its temporary controls", local, async (t) => {
  const p = await project(t, { "pause.py": "value=41\nprint(value)\n" });
  await p.open("pause.py");
  await p.page.locator('.ide-breakpoints [data-line="2"]').click();
  await p.button("调试").click();
  await p.page.locator(".ide-debug[data-state=paused] .ide-frames button").first().waitFor();
  await p.button("语言服务").click();
  await p.button("撤销项目信任").click();
  await p.button("信任项目并启用").waitFor();
  await p.button("继续执行").waitFor({ state: "detached", timeout: 3000 });
  const job = p.calls.find((c) => c.request.type === "debug");
  assert.ok(job && p.calls.some((c) => c.id === job.id && c.request.type === "stop"));
  assert.equal(await p.page.locator(".cm-line.ide-paused-line").count(), 0);
});

test(
  "Agent edits keep breakpoints on the right statements in visible and background tabs",
  local,
  async (t) => {
    const body = "first = 1\nsecond = 2\nthird = 3\nprint(second)\n";
    const p = await project(t, { "code.py": body, "note.txt": "next" });
    await p.open("code.py");
    const line = (n) => p.page.locator('.ide-breakpoints [data-active="true"][data-line="' + n + '"]');
    await p.page.locator('.ide-breakpoints [data-line="2"]').click();
    await p.write("code.py", "# new\n" + body);
    await p.button("接受全部").waitFor();
    await line(3).waitFor({ timeout: 2400 });
    await p.button("接受全部").click();
    await p.open("note.txt");
    await p.write("code.py", "# new\n# other\n" + body);
    await p.page.waitForFunction(
      (root) => JSON.parse(localStorage.getItem("ide.debug:" + root)).breakpoints["code.py"]?.[0] === 4,
      p.root,
      { timeout: 2400 },
    );
    await p.open("code.py");
    await line(4).waitFor();
    await p.button("撤销全部").click();
    await line(3).waitFor({ timeout: 2400 });
  },
);
