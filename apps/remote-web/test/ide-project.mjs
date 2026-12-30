//! Connects Playwright to real IDE tools and confines file writes to a new temporary project.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, readFile, writeFile, mkdir, readdir, realpath, rm } from "node:fs/promises";
import { once } from "node:events";
import assert from "node:assert/strict";
import { hostPage } from "./ide-host.mjs";

export const local = { skip: !process.env.QUERYONE_IDE_HOST || !process.env.IDE_VITE_URL, timeout: 90000 };

export async function project(t, sources, { trusted = true, zh = true, width = 1440 } = {}) {
  const { page, shell } = await hostPage(t);
  const trace = !!process.env.QUERYONE_IDE_TRACE;
  if (trace) {
    shell.on("pageerror", (err) => console.error(err.stack));
    shell.on("console", (msg) => console.log(msg.type(), msg.text().slice(0, 320)));
  }
  shell.setDefaultTimeout(12000);
  await shell.setViewportSize({ width, height: 860 });
  const root = await mkdtemp(join(tmpdir(), "q1-ide-"));
  const file = (name) => {
    const full = resolve(root, name);
    assert.ok(full.startsWith(root + (process.platform === "win32" ? "\\" : "/")));
    return full;
  };
  const disk = (name) => readFile(file(name), "utf8");
  const write = async (name, contents) => {
    await mkdir(dirname(file(name)), { recursive: true });
    await writeFile(file(name), contents);
  };
  for (const [name, text] of Object.entries(sources)) await write(name, text);
  const host = spawn(process.env.QUERYONE_IDE_HOST, ["--ignored", "--nocapture", "browser_channel"], {
    env: { ...process.env, QUERYONE_IDE_FIXTURE: root, CARGO_TARGET_DIR: join(root, "target") },
    stdio: ["pipe", "pipe", "inherit"],
    windowsHide: true,
  });
  const closed = once(host, "exit");
  const pending = new Map();
  const calls = [];
  const stopHost = () => host.stdin.end();
  shell.on("close", stopHost);
  t.after(async () => {
    stopHost();
    await closed;
    const absolute = await realpath(root);
    assert.equal(dirname(absolute), await realpath(tmpdir()));
    assert.ok(basename(absolute).startsWith("q1-ide-"));
    await rm(absolute, { recursive: true, maxRetries: 4, retryDelay: 200 });
  });
  createInterface({ input: host.stdout }).on("line", (line) => {
    if (!line.startsWith("IDE ")) return;
    const { stream, event, seq, error, value } = JSON.parse(line.slice(4));
    if (stream) {
      if (trace) console.log("FROM", stream, JSON.stringify(event).slice(0, 280));
      void page
        .evaluate(({ stream, event }) => window.deliver?.(stream, event), { stream, event })
        .catch(() => {});
    } else if (seq) {
      pending.get(seq)?.({ value, error });
      pending.delete(seq);
    }
  });
  await shell.exposeFunction("callProject", (call) => {
    if (trace) console.log("TO", call.seq, JSON.stringify(call.request).slice(0, 340));
    calls.push(call);
    return new Promise((resolve) => {
      pending.set(call.seq, resolve);
      host.stdin.write(JSON.stringify(call) + "\n");
    });
  });
  await shell.exposeFunction("projectSave", async ({ path, original, text }) => {
    if ((await disk(path)) !== original) return false;
    await write(path, text);
    return true;
  });
  await shell.exposeFunction("listProject", async (folder = "") =>
    (await readdir(folder ? file(folder) : root, { withFileTypes: true })).map((entry) => ({
      path: folder ? folder + "/" + entry.name : entry.name,
      kind: entry.isDirectory() ? "directory" : "file",
    })),
  );
  await page.evaluate(
    async ({ root, zh, trusted }) => {
      const { createElement: h, createRoot, flushSync, useRemoteStore, host } = window.ideTest;
      host.setAttribute("data-ide-services", "");
      const streams = new Map();
      let seq = 0;
      window.deliver = (id, event) => {
        streams.get(id)?.(event);
        if (event.type === "exit") streams.delete(id);
      };
      host.addEventListener("workspace-tool", (e) => {
        const { action, id, value } = e.detail;
        if (action === "save") {
          void window
            .projectSave({ path: value.path, original: value.original, text: value.text })
            .then((ok) => value.resolve(ok, "changed on disk"));
          return;
        }
        if (action !== "ide") return;
        e.preventDefault();
        const n = ++seq;
        if (value.root !== root) throw new Error("Wrong project");
        if (value.emit) streams.set(n, value.emit);
        value.signal?.addEventListener(
          "abort",
          () => {
            streams.delete(n);
            void window.callProject({ seq: ++seq, id, request: { type: "stop" } });
          },
          { once: true },
        );
        void window.callProject({ seq: n, id, request: value.request }).then(({ error, value: response }) => {
          if (error) value.reject(error);
          else value.resolve(response);
        });
      });
      if (trusted) localStorage.setItem("ide.trusted:" + root, "true");
      window.commands = [];
      useRemoteStore.setState({
        place: { kind: "session", workspace: root, session: "one", agent: "codex" },
        locale: zh ? "zh" : "en",
        online: true,
        chat: { session: "one", agent: "codex", open: true, running: false },
        overview: {
          type: "overview",
          reachable: true,
          workspaces: [{ id: root, chats: [{ id: "one", label: "Test", agent: "codex" }] }],
        },
        sendCommand: async (command) => {
          window.commands.push(command);
          const { type, directory } = command;
          if (type === "project_files") return { type, entries: await window.listProject(directory) };
          if (type === "git_status") return { type, status: { isRepo: false, files: [] } };
          return { type: "done" };
        },
      });
      await import("/src/index.css");
      const { ProjectIde } = await import("/src/components/layout/ProjectIde.tsx");
      const mount = document.querySelector("#root");
      mount.classList.add("ide-window");
      mount.style.cssText = "position:relative;display:flex;height:100vh";
      const app = createRoot(mount);
      window.renderIde = (key) =>
        flushSync(() =>
          app.render([
            h(ProjectIde, { key, root, zh, exit() {} }),
            h("main", { key: "agent", className: "relative min-w-0 flex-1" }),
          ]),
        );
      window.renderIde("first");
    },
    { root, zh, trusted },
  );
  const button = (name) => page.getByRole("button", { name, exact: true });
  if (trace) {
    const timer = setTimeout(async () => {
      if (shell.isClosed()) return;
      console.log("VIEW", await page.locator("body").innerText());
      await shell.screenshot({ path: join(process.env.QUERYONE_IDE_SHOTS, "trace.png") });
    }, 4500);
    shell.once("close", () => clearTimeout(timer));
  }
  const tree = page.locator(".ide-tree");
  const editor = page.locator(".ide-editor .cm-content");
  async function open(path) {
    await tree.getByText(path, { exact: true }).first().click();
    await editor.waitFor();
    await page.waitForFunction(
      (name) => document.querySelector(".ide-breadcrumbs").textContent.includes(name),
      path,
    );
  }
  const capture = async (name) => {
    if (!process.env.QUERYONE_IDE_SHOTS) return;
    await shell.screenshot({ path: join(process.env.QUERYONE_IDE_SHOTS, name + ".png") });
  };
  return { root, page, shell, button, tree, editor, open, write, disk, calls, capture };
}
