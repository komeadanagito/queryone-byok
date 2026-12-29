//! Exercises both Agent entry paths against the desktop's own HTML and scripts.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";

const base = process.env.QUERYONE_TEST_DESKTOP;
const engine = process.env.ENGINE ?? (process.platform === "win32" ? "chromium" : "webkit");

test("reopening Agent from the sidebar selects the requested chat even after leaving the workspace", {
  skip: !base,
}, async (t) => {
  const browser = await createRequire(import.meta.url)("playwright")[engine].launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ locale: "zh-CN" });
  page.setDefaultTimeout(8000);
  const chats = [
    { id: "first", label: "Default", state: "idle" },
    { id: "a+b / 会话", label: "Target", state: "running" },
  ];
  await page.routeWebSocket("**/agent/ws", (socket) => {
    const send = (message) => socket.send(JSON.stringify(message));
    socket.onMessage((data) => {
      const { attach, command } = JSON.parse(data);
      if (attach) send({
        type: "chat", session: attach, open: true, from: 0,
        rows: [{ kind: "human", key: "question", text: "Message in " + attach }],
      });
      if (command) send({ type: "done" });
    });
    send({ type: "overview", reachable: true, cursor: true, workspaces: [{ id: "/repo", title: "repo", chats }] });
  });

  // Tauri sets the main window hash when the tray posts to desktop/show-session.
  const resume = (session) => page.evaluate((id) => {
    location.hash = "#/remote/agent?" + new URLSearchParams({ session: id });
  }, session);
  const workspace = page.frameLocator("iframe");
  const message = (chat) => workspace.getByText("Message in " + chat.id, { exact: true });
  await page.goto(base + "/__byok-api__/#/remote");
  await page.getByRole("button", { name: "进入 Agent", exact: true }).click();
  await message(chats[0]).waitFor();
  await page.getByRole("link", { name: "返回", exact: true }).click();
  await page.locator("iframe").waitFor({ state: "detached" });

  await resume(chats[1].id);
  await message(chats[1]).waitFor();
  const frame = page.frames()[1];
  assert.equal(new URL(page.url()).hash, "#/remote/agent");
  await resume(chats[0].id);
  await message(chats[0]).waitFor();
  assert.equal(page.frames()[1], frame, "switching chats must keep the current workspace");
});
