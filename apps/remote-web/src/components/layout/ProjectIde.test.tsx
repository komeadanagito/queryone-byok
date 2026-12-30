//! Verifies the desktop IDE leaves room for the outer window controls.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { useRemoteStore } from "~/transport/store";
import { ProjectIde } from "./ProjectIde";

vi.mock("~/lib/theme", () => ({
  readStoredTheme: () => "auto",
  applyThemeToDom: () => "light",
}));
vi.mock("./TerminalPanel", () => ({ TerminalPanel: () => null }));

it("opens the editor and chat together with three tool windows and the history list closed", () => {
  vi.stubGlobal("window", {
    location: { pathname: "/__byok-api__/api/remote/agent/index.html" },
    frameElement: null,
  });
  const initial = useRemoteStore.getInitialState();
  const { place, locale } = initial;
  initial.place = { kind: "session", workspace: "/repo/app", session: "a" };
  initial.locale = "zh";
  try {
    const html = renderToStaticMarkup(<ProjectIde root="/repo/app" zh exit={() => {}} />);
    const header = html.match(/<header[^>]*>/)?.[0];
    expect(header).toContain("data-ide-toolbar");
    const toolbar = html.split("</header>")[0]!;
    expect(toolbar).not.toContain("QueryOne");
    expect(toolbar).toContain('aria-label="切换项目"');
    expect(toolbar).toContain("app");
    expect(toolbar).not.toContain("git-branch");
    const rail = html.match(/<nav[^>]*aria-label="工具窗口"[^>]*>(.*?)<\/nav>/s)?.[1] ?? "";
    expect(rail.match(/<button/g)).toHaveLength(3);
    expect(rail).toContain('aria-label="项目"');
    expect(rail).toContain('aria-label="提交"');
    expect(rail).toContain('aria-label="拉取请求"');
    expect(html).toContain("随处搜索");
    expect(html).toContain("转到文件");
    expect(html).toContain("最近的文件");
    expect(html).toContain("/repo/app");
    expect(html).toContain('data-chat="true"');
    expect(toolbar).toMatch(/<button[^>]*aria-pressed="true"[^>]*aria-label="对话栏"/);
    expect(html).toContain('aria-label="新建对话"');
    expect(html).toMatch(/<button[^>]*aria-label="项目对话"[^>]*aria-pressed="false"/);
    expect(html).not.toContain('id="ide-project-conversations"');
    expect(html).not.toContain("收起对话栏");
    expect(html.match(/role="separator" aria-orientation="vertical"/g)).toHaveLength(2);
    expect(html).not.toContain('aria-label="源代码管理"');
    expect(html).toContain('aria-label="工作区工具"');
    expect(html.match(/role="tablist"/g)).toHaveLength(1);
    expect(html).not.toContain("关闭面板");
    expect(html).not.toContain("历史对话");
    expect(html).not.toContain('aria-label="搜索文件"');
    expect(html).not.toContain("设置");
  } finally {
    Object.assign(initial, { place, locale });
    vi.unstubAllGlobals();
  }
});

it("starts history with the current project's conversations without a heading or total", async () => {
  const state = useRemoteStore.getInitialState();
  const before = state.overview;
  try {
    state.overview = {
      type: "overview",
      reachable: true,
      workspaces: [
        {
          id: "/repo/app",
          chats: [
            { id: "1", agent: "codex", label: "Active task", state: "running" },
            { id: "2", agent: "claude", label: "Older task", updatedAt: 1 },
          ],
        },
        { id: "/other/app", chats: [{ id: "3", label: "Unrelated task" }] },
      ],
    };
    const { ProjectConversations } = await import("./ProjectConversations");
    const html = renderToStaticMarkup(<ProjectConversations root="/repo/app" zh />);
    expect(html).toContain('role="separator" aria-orientation="vertical" aria-label="项目对话"');
    expect(html.replace(/<[^>]*>/g, "").trimStart()).toMatch(/^Active task/);
    expect(html).toContain("Active task");
    expect(html).toContain("Older task");
    expect(html).not.toContain("Unrelated task");
  } finally {
    state.overview = before;
  }
});
