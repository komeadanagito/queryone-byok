//! Verifies the draft agent selector exposes the active choice.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { DraftHero, NoProjectsHero } from "./NoProjectsHero";
import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

it("shows Grok Build alongside Codex with exactly one active choice", () => {
  const state = useRemoteStore.getInitialState();
  const before = { ...state };
  try {
    state.place = { kind: "draft", workspace: "/repo", agent: "codex" };
    state.overview = {type:"overview", reachable:true, cursor:true, agents:[{id:"codex",available:true}],workspaces:[{id:"/repo",cursor:true,chats:[]}]};
    const html = renderToStaticMarkup(<DraftHero />);
    expect(html).toContain('aria-label="Grok Build"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(html).toContain('aria-pressed="false"');
    state.overview.agents = [];
    state.place.agent = "cursor";
    expect(renderToStaticMarkup(<DraftHero />)).toContain("Grok Build");
  } finally {
    Object.assign(state, before);
  }
});

it("keeps five choices and the active agent name visible on narrow screens", () => {
  const s = useRemoteStore.getInitialState();
  const before = {...s};
  try {
    s.place = {kind:"draft",workspace:"/repo",agent:"opencode"};
    s.overview = {type:"overview",reachable:true,cursor:true,agents:["codex","claude_code","opencode","antigravity"].map(id=>({id,available:true})),workspaces:[{id:"/repo",cursor:true,chats:[]}]};
    const html = renderToStaticMarkup(<DraftHero/>);
    expect(html.match(/aria-pressed=/g)).toHaveLength(5);
    expect(html).toContain('aria-label="OpenCode"');
    expect(html).toContain('<output');
    expect(html).toContain("@container");
    expect(html).toMatch(/grid-flow-col[^"]*rounded-full/);
    expect(html).toMatch(/agent-pill[^"]*rounded-full/);
    expect(html).toMatch(/<button[^>]*aria-label="Grok Build"[^>]*>.*?>Grok Build<\/span><\/button>/);
  } finally { Object.assign(s,before); }
});

it("offers touch instructions and large actions on phones and keeps desktop shortcuts", () => {
  const state = useRemoteStore.getInitialState();
  const before = {...state};
  try {
    state.locale = "en";
    state.overview = {type:"overview",reachable:true,cursor:true,workspaces:[{id:"/repo",cursor:true,chats:[]}]};
    vi.stubEnv("VITE_MOBILE", "1");
    const mobile = renderToStaticMarkup(<NoProjectsHero />);
    expect(mobile).toContain("Tap Search");
    expect(mobile).not.toContain("⌘K");
    expect(mobile.match(/min-h-11/g)).toHaveLength(2);
    vi.stubEnv("VITE_MOBILE", "0");
    vi.stubGlobal("navigator", { userAgent: "Windows NT" });
    expect(renderToStaticMarkup(<NoProjectsHero />)).toContain("Ctrl+K");
    vi.stubGlobal("navigator", { userAgent: "Macintosh" });
    expect(renderToStaticMarkup(<NoProjectsHero />)).toContain("⌘K");
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    Object.assign(state,before);
  }
});
