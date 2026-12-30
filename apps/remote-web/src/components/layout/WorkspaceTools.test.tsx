//! Checks which desktop tools can act on the selected workspace.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Files, preview } from "./Files";

it("opens the project tree immediately when browsing without a selected file", () => {
  const html = renderToStaticMarkup(<Files root="repo" initial="" nav={{ zh: false, path: "", select: vi.fn() }} />);
  expect(html).toContain('aria-pressed="true"');
});

import { WorkspaceTools } from "./WorkspaceTools";
import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

it.each([
  ["/", "E:/repo", true],
  ["/__byok-api__/api/remote/agent/index.html", "ssh://box/repo", true],
  ["/__byok-api__/api/remote/agent/index.html", "/repo", false],
])("keeps previews scoped to the project without a local desktop workspace (%s, %s)", async (pathname, root, native) => {
  const remote = vi.spyOn(useRemoteStore.getState(), "previewProjectFile").mockResolvedValue(null);
  const dispatchEvent = vi.fn();
  vi.stubGlobal("window", { location: { pathname }, frameElement: { hasAttribute: () => native, dispatchEvent } });
  try {
    await preview(root, "build/image.png");
    expect(remote).toHaveBeenCalledWith("build/image.png");
    expect(dispatchEvent).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    remote.mockRestore();
  }
});

it("opens local project images using a single native path even when the workspace has Windows separators", async () => {
  const remote = vi.spyOn(useRemoteStore.getState(), "previewProjectFile").mockResolvedValue(null);
  const paths: string[] = [];
  vi.stubGlobal("window", {
    location: { pathname: "/__byok-api__/api/remote/agent/index.html" },
    frameElement: {
      hasAttribute: (key: string) => key === "data-native-tools",
      dispatchEvent: ({ detail }: CustomEvent) => {
        paths.push(detail.value.path);
        detail.value.resolve(null);
      },
    },
  });
  try {
    await preview("E:\\my repo\\", "temp/图.png");
    await preview("E:\\my repo", "E:/my repo/other.png");
    expect(paths).toEqual(["E:/my repo/temp/图.png", "E:/my repo/other.png"]);
    expect(remote).not.toHaveBeenCalled();
    await preview("E:\\my repo", "src/main.rs");
    expect(remote).toHaveBeenCalledWith("src/main.rs");
  } finally {
    vi.unstubAllGlobals();
    remote.mockRestore();
  }
});

it("shows project files and changes for local work and keeps SSH paths off the local disk", () => {
  const state = useRemoteStore.getInitialState();
  const before = { ...state };
  try {
    state.locale = "en";
    state.place = { kind: "session", session: "one", workspace: "/project" };
    const render = () => renderToStaticMarkup(<WorkspaceTools />);
    expect(render()).toContain("Files");
    expect(render()).toContain("Changes");
    expect(render()).toContain("Browser");
    expect(render()).toContain("Terminal output");
    expect(render()).toContain("Side chat");
    state.place.workspace = "ssh://box/project";
    expect(render()).not.toContain("Files");
    expect(render()).not.toContain("Changes");
  } finally {
    Object.assign(state, before);
  }
});

it("offers all five desktop workspace tools with the project name and change counts", () => {
  const state = useRemoteStore.getInitialState();
  const before = { ...state };
  vi.stubGlobal("window", { location: { pathname: "/__byok-api__/api/remote/agent/index.html" } });
  try {
    state.locale = "zh";
    state.place = { kind: "draft", workspace: "/repo/demo", agent: "cursor" };
    const html = renderToStaticMarkup(<WorkspaceTools />);
    for (const name of ["文件", "更改", "终端", "浏览器", "侧边对话"]) {
      expect(html).toContain('aria-label="' + name + '"');
    }
    expect(html).not.toContain("画布");
    expect(html).toContain("demo");
  } finally {
    vi.unstubAllGlobals();
    Object.assign(state, before);
  }
});

import { AddressForm, TerminalOutput } from "./WebTools";

it("lists each web link once and keeps credentials and non-web links out of the phone browser", () => {
  const state = useRemoteStore.getInitialState();
  const previous = state.rows;
  try {
    state.rows = [{ key: "1", kind: "assistant", blocks: [{ runs: [
      { text: "Docs", href: "https://example.com/docs" },
      { text: "Again", href: "https://example.com/docs" },
      { text: "Private", href: "https://secret@example.com/" },
      { text: "File", href: "/project/main.rs" },
    ] }] }];
    const html = renderToStaticMarkup(<AddressForm zh={false} />);
    expect(html.match(/href="https:\/\/example.com\/docs"/g)).toHaveLength(1);
    expect(html).not.toContain("secret");
    expect(html).not.toContain("main.rs");
    state.rows = [{ key: "2", kind: "tool", tool: { command: "pwd", output: "/repo" } }];
    const output = renderToStaticMarkup(<TerminalOutput zh={false} />);
    expect(output).toContain("pwd");
    expect(output).toContain("/repo");
  } finally {
    state.rows = previous;
  }
});

import { FileTree, UnifiedDiffView } from "../diff/Review";
import { IdeFile } from "./IdeFile";
import { BrowserPanel } from "./BrowserPanel";

it("recognizes the same image formats in file tabs as in Grok Build image tools", () => {
  const icon = (ext: string) => renderToStaticMarkup(<IdeFile path={"preview." + ext} />);
  for (const ext of ["JPEG", "jpg", "gif", "webp"]) expect(icon(ext)).toBe(icon("png"));
  expect(icon("ts")).not.toBe(icon("png"));
});

it("uses the editor's file symbols in both the change list and the full patch", () => {
  const path = "src/main.py";
  const icon = renderToStaticMarkup(<IdeFile path={path} />);
  const files = [{ path, status: "M", additions: 1, deletions: 1 }];
  expect(renderToStaticMarkup(<FileTree files={files} zh={false} progress={{ reviewed: new Set(), toggle() {} }} />)).toContain(icon);
  const diff = "diff --git a/src/main.py b/src/main.py\n@@ -1 +1 @@\n-old\n+new";
  expect(renderToStaticMarkup(<UnifiedDiffView path={null} zh={false} diff={diff} emptyLabel="" />)).toContain(icon);
});

it("distinguishes removed and added lines at the same position for comments", () => {
  const view = renderToStaticMarkup(
    <UnifiedDiffView path="a.ts" zh={false} diff={"@@ -7 +7 @@\n-before\n+after"} emptyLabel="" />,
  );
  expect(view).toContain("Comment on a.ts −7");
  expect(view).toContain("Comment on a.ts +7");
});

it("keeps per-file comment links and counts the unchanged lines before a deletion in a Windows patch", () => {
  const diff = [
    "diff --git a/a.ts b/a.ts", "@@ -8 +7,0 @@", "-removed",
    "diff --git a/b.js b/b.js", "@@ -0,0 +1 @@", "+new",
  ].join("\r\n");
  const view = renderToStaticMarkup(<UnifiedDiffView path={null} zh={false} diff={diff} emptyLabel="" />);
  expect(view).toContain("7 unchanged lines");
  expect(view).toContain("Comment on a.ts −8");
  expect(view).toContain("Comment on b.js +1");
  expect(view).not.toContain("\r");
});

it("allows commenting on a web element without inserting it into the draft", () => {
  const view = renderToStaticMarkup(<BrowserPanel zh={false} />);
  expect(view).toContain("Comment on element");
  expect(view).toContain("Pick element");
});

it("exposes the live Artifacts preview tab and Worktree without duplicate conversation actions", () => {
  const state = useRemoteStore.getInitialState();
  const before = { ...state };
  try {
    state.locale = "en";
    state.place = { kind: "session", session: "one", workspace: "/project" };
    state.rows = [
      {
        key: "a1",
        kind: "assistant",
        blocks: [{ kind: "code", info: "html", text: "<section>Demo</section>" }],
      },
    ];
    const html = renderToStaticMarkup(<WorkspaceTools />);
    expect(html).toContain('aria-label="Artifacts"');
    expect(html).not.toContain('aria-label="Side Q&amp;A"');
    expect(html).not.toContain('aria-label="Fork session"');
    expect(html).toContain('aria-label="Git Worktrees"');
  } finally {
    Object.assign(state, before);
  }
});

it("a side draft and its messages cannot replace the main conversation", async () => {
  const { createWorkspaceStore } = await import("~/transport/store");
  const main = useRemoteStore.getState();
  const side = createWorkspaceStore("/side").store;
  side.setState({place:{kind:"draft",workspace:"/side",agent:"cursor"}, rows:[{key:"a",kind:"human",text:"side"}]});
  expect(useRemoteStore.getState()).toBe(main);
  expect(side.getState().rows).not.toBe(main.rows);
});
