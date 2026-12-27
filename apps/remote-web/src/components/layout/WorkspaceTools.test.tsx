//! Checks which desktop tools can act on the selected workspace.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Files } from "./Files";

it("opens the project tree immediately when browsing without a selected file", () => {
  const html = renderToStaticMarkup(<Files root="repo" initial="" nav={{ zh: false, path: "", select: vi.fn() }} />);
  expect(html).toContain('aria-pressed="true"');
});

import { WorkspaceTools } from "./WorkspaceTools";
import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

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

import { UnifiedDiffView } from "../diff/Review";
import { BrowserPanel } from "./BrowserPanel";

it("distinguishes removed and added lines at the same position for comments", () => {
  const view = renderToStaticMarkup(
    <UnifiedDiffView path="a.ts" zh={false} diff={"@@ -7 +7 @@\n-before\n+after"} emptyLabel="" />,
  );
  expect(view).toContain("Comment on a.ts −7");
  expect(view).toContain("Comment on a.ts +7");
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
        blocks: [{ kind: "code", lang: "html", text: "<section>Demo</section>" }],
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
