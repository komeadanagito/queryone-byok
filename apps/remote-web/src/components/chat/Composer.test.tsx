//! Checks the compact draft controls and the context breakdown.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { Composer } from "./Composer";
import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));
import { ContextDetails } from "./ContextMeter";

it("explains when Cursor only has SSH history and restores text input when the session is live", () => {
  const state = useRemoteStore.getInitialState();
  const previous = { ...state };
  try {
    state.locale = "zh";
    state.place = { kind: "session", workspace: "ssh://host/repo", session: "far" };
    state.chat = { type: "chat", session: "far", readOnly: true, canSendText: false };
    const render = () => renderToStaticMarkup(<Composer />);
    expect(render()).toContain("请在 Cursor 中打开原 SSH 会话");
    expect(render()).toMatch(/<textarea[^>]*\breadonly\b/i);
    state.chat.canSendText = true;
    expect(render()).toContain("向 Cursor SSH 会话发送文字");
    expect(render()).not.toMatch(/<textarea[^>]*\breadonly\b/i);
  } finally {
    Object.assign(state, previous);
  }
});

it("keeps only add and send inside the writing surface", () => {
  const state = useRemoteStore.getInitialState();
  const previous = state.place;
  try {
    state.place = { kind: "draft", workspace: "/repo", agent: "codex" };
    const html = renderToStaticMarkup(<Composer />);
    const row = html.split("composer-glass")[1]?.split("composer-settings")[0];
    expect(row).toContain("textarea");
    expect(row?.match(/<button/g)).toHaveLength(2);
    expect(row).toContain("lucide-plus");
  } finally {
    state.place = previous;
  }
});
it("separates usage from capacity and only shows reported breakdowns", () => {
  const html = renderToStaticMarkup(<ContextDetails zh={false} data={{used:80400,limit:400000,mcp:["Read"],skills:["Review"]}}/>);
  for (const text of ["20% used","80.4K / 400K","319.6K","Read","Review"]) expect(html).toContain(text);
  expect(html).not.toContain("33K");
});

it("shows measured usage separately from available tools and project files", () => {
  const html = renderToStaticMarkup(<ContextDetails zh data={{
    used: 80400, limit: 400000, categories: [["Cached input",80000],["New input",400]],
    mcp:["docs / read"], skills:["review"], catalog:{tools:2000,skills:1100,files:[["AGENTS.md",500]],compact:320000},
  }}/>);
  for (const text of ["缓存输入","新增输入","AGENTS.md","320K","319.6K","≈2K","≈1.1K"]) expect(html).toContain(text);
});

import { modelGroups } from "./modelGroups";

it("keeps same-name Claude choices distinct and searchable by provider", () => {
  const a = {id:"a",label:"MiniMax",provider:"WorkBuddy CN"};
  const b = {id:"b",label:"MiniMax",provider:"Local"};
  expect(modelGroups([a,b],"workbuddy")).toEqual([["WorkBuddy CN",[a]]]);
  expect(modelGroups([a,b],"")).toEqual([["WorkBuddy CN",[a]],["Local",[b]]]);
});

import { WorkLogGroup } from "./WorkLog";
it("shows the most recent command before expanding the tool calls", () => {
 const html=renderToStaticMarkup(<WorkLogGroup rows={[{key:"a",kind:"tool",tool:{title:"Run", command:"git status"}}] as any} onPreviewFile={()=>{}}/>);
 expect(html).toContain("git status");
});

it("shows the agent default without requiring a model choice", () => {
  const state = useRemoteStore.getInitialState();
  const before = {...state};
  try {
    state.locale="en";
    state.place={kind:"draft",workspace:"/repo",agent:"codex"};
    expect(renderToStaticMarkup(<Composer />)).toContain("Agent default");
  } finally { Object.assign(state,before); }
});

import { ChatView } from "./ChatView";
it("renders a branch with structured messages and keeps prompt labels out of the view", () => {
  const state=useRemoteStore.getInitialState();
  const before={...state};
  try {
    state.rows=[];
    state.place={kind:"draft",workspace:"/repo",agent:"codex",conversation:{
      source:"source",title:"Demo",text:"User: hello\n\nAssistant: **reply**",
      rows:[{kind:"human",key:"a",text:"hello"},{kind:"assistant",key:"b",blocks:[{kind:"code",text:"reply"}]}]
    }};
    const html=renderToStaticMarkup(<ChatView/>);
    expect(html).not.toContain("Assistant:");
    expect(html).toContain("hello");
    expect(html).toMatch(/<code[^>]*>reply/);
  } finally {Object.assign(state,before);}
});

it("perches the selected pet on the composer and follows live operations, not old tools", () => {
  const state = useRemoteStore.getInitialState();
  const previous = { ...state };
  try {
    state.place = { kind: "session", workspace: "/tmp", session: "pet" };
    state.chat = { type: "chat", session: "pet", agent: "codex" };
    const render = () => renderToStaticMarkup(<Composer />);
    expect(render()).toContain('data-pet="codex"');
    expect(render()).toContain('data-action="idle"');
    state.chat.running = true;
    for (const kind of ["read", "search", "edit", "run"]) {
      state.rows = [{ key: kind, kind: "tool", status: "loading", tool: { kind } }];
      expect(render()).toContain('data-action="' + kind + '"');
    }
    state.rows[0].status = "done";
    expect(render()).toContain('data-action="think"');
    state.chat.asked = [{ id: "approval", kind: "approval" }];
    expect(render()).toContain('data-action="wait"');
    state.chat = { type: "chat", agent: "claude_code" };
    expect(render()).toContain('data-pet="claude_code"');
    expect(render()).toContain('data-action="idle"');
  } finally {
    Object.assign(state, previous);
  }
});

it("offers stop for a running desktop Codex terminal only while it is writable", () => {
  const state = useRemoteStore.getInitialState();
  const previous = { ...state };
  vi.stubGlobal("window", { location: { pathname: "/__byok-api__/api/remote/agent/index.html" } });
  try {
    state.locale = "zh";
    state.online = true;
    state.place = { kind: "session", workspace: "/repo", session: "codex:t" };
    const render = (readOnly: boolean, running: boolean) => {
      state.chat = {agent:"codex", running, externalRunning:running, readOnly} as typeof state.chat;
      return renderToStaticMarkup(<Composer />);
    };
    expect(render(false,true)).toContain('aria-label="停止生成"');
    expect(render(true,true)).not.toContain('aria-label="停止生成"');
    expect(render(false,false)).not.toContain('aria-label="停止生成"');
  } finally {
    vi.unstubAllGlobals();
    Object.assign(state, previous);
  }
});
