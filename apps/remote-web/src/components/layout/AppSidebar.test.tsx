//! Keeps project actions reachable without hover on touchscreens.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { useRemoteStore } from "~/transport/store";
import { AppSidebar } from "./AppSidebar";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

it("gives touch users separate 44px targets for opening a project and starting a thread", () => {
  const state = useRemoteStore.getInitialState();
  const before = { ...state };
  vi.stubGlobal("window", { location: { pathname: "/" } });
  try {
    state.locale = "en";
    state.groupBy = "project";
    state.overview = { type: "overview", reachable: true, cursor: true, workspaces: [
      { id: "/repo", cursor: true, chats: [] },
    ] };
    const html = renderToStaticMarkup(<AppSidebar />);
    expect(html.indexOf("lucide-panel-left")).toBeLessThan(html.indexOf("lucide-square-pen"));
    expect(html).toContain("pt-[env(safe-area-inset-top)]");
    expect(html).toContain("pl-[env(safe-area-inset-left)]");
    for (const title of ["New thread", "Toggle sidebar", "Add project", "Settings", "Appearance"]) {
      const button = html.match(new RegExp('<button[^>]+title="' + title + '"[^>]*>'))?.[0];
      expect(button, title).toContain("pointer-coarse:size-11");
    }
    expect(html.match(/<button[^>]+aria-pressed=[^>]+pointer-coarse:min-h-11/g)).toHaveLength(3);
    const action = html.match(/<button[^>]+title="New thread in project"[^>]*>/)?.[0];
    expect(action).toContain("pointer-coarse:opacity-100");
    expect(action).toContain("pointer-coarse:size-11");
    expect(action).toContain("pointer-coarse:static");
    expect(html).toMatch(/<button[^>]+aria-expanded=[^>]+pointer-coarse:h-11/);
  } finally {
    Object.assign(state, before);
    vi.unstubAllGlobals();
  }
});

it("targets the open project even when another project is listed first", async () => {
  const { draftWorkspace } = await import("./AppSidebar");
  expect(draftWorkspace("/current", "/first")).toBe("/current");
  expect(draftWorkspace(undefined, "/first")).toBe("/first");
});
