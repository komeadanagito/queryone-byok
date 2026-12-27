//! Verifies WorkspaceHeader quick triggers (InboxBanner, Side Q&A, Fork, Worktrees) and store command wiring.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { placeKey, useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

import { WorkspaceHeader } from "./WorkspaceHeader";

describe("WorkspaceHeader workbench triggers", () => {
  it("keeps worktrees and inbox without duplicate branch or side Q&A actions for an active local session", () => {
    const state = useRemoteStore.getInitialState();
    const before = { ...state };
    vi.stubGlobal("window", { location: { pathname: "/" } });
    try {
      state.locale = "en";
      state.online = true;
      state.place = { kind: "session", session: "s1", workspace: "/repo/app" };
      state.overview = {
        type: "overview",
        reachable: true,
        workspaces: [
          {
            id: "/repo/app",
            title: "app",
            chats: [
              { id: "s1", label: "Implement feature", state: "running", branch: "feat/ui" },
              { id: "s2", label: "Approve deploy", state: "waiting", updatedAt: 500 },
            ],
          },
        ],
      };

      const html = renderToStaticMarkup(<WorkspaceHeader />);
      expect(html).toContain("Open IDE");
      expect(html).toContain("lucide-arrow-up-right");
      expect(html).not.toContain("lucide-code-xml");
      expect(html).toContain('aria-label="Git Worktrees"');
      expect(html).not.toContain('aria-label="Fork session"');
      expect(html).not.toContain('aria-label="Side Q&amp;A"');
      expect(html).toContain("feat/ui");
      expect(html).toContain("Approve deploy");
      expect(html).toContain("1 thread awaiting input");
    } finally {
      vi.unstubAllGlobals();
      Object.assign(state, before);
    }
  });

  it("handles both native and draft-seeded fork replies from the server", async () => {
    const prev = useRemoteStore.getState();
    const selectSession = vi.fn();
    const startDraft = vi.fn();
    const setDraftText = vi.fn();
    const toast = vi.fn();

    const sendCommand = vi
      .fn()
      .mockResolvedValueOnce({
        type: "forked",
        sourceSession: "s1",
        session: "s-forked",
        draft: null,
        workspace: "/repo/app",
        agent: "codex",
        turn: 2,
        totalTurns: 3,
        prompt: null,
        native: true,
      })
      .mockResolvedValueOnce({
        type: "forked",
        sourceSession: "s1",
        session: null,
        draft: "/repo/app",
        workspace: "/repo/app",
        agent: "cursor",
        turn: 1,
        totalTurns: 3,
        prompt: "Continue from turn 1 summary",
        native: false,
      });

    useRemoteStore.setState({
      locale: "en",
      place: { kind: "session", session: "s1", workspace: "/repo/app" },
      sendCommand,
      selectSession,
      startDraft,
      setDraftText,
      toast,
    });

    try {
      expect(await useRemoteStore.getState().forkSession(2)).toBe(true);
      expect(sendCommand).toHaveBeenNthCalledWith(1, { type: "fork", session: "s1", turn: 2 });
      expect(selectSession).toHaveBeenCalledWith("s-forked", {
        kind: "session",
        session: "s-forked",
        workspace: "/repo/app",
        agent: "codex",
      });

      expect(await useRemoteStore.getState().forkSession()).toBe(true);
      expect(sendCommand).toHaveBeenNthCalledWith(2, { type: "fork", session: "s1" });
      expect(startDraft).toHaveBeenCalledWith("/repo/app", "cursor");
      expect(setDraftText).toHaveBeenCalledWith(
        placeKey(useRemoteStore.getState().place),
        "Continue from turn 1 summary",
      );
    } finally {
      useRemoteStore.setState(prev);
    }
  });

  it("wires listWorktrees, createWorktree, and removeWorktreeByPath commands cleanly", async () => {
    const prev = useRemoteStore.getState();
    const sendCommand = vi
      .fn()
      .mockResolvedValueOnce({
        type: "worktree_list",
        repoRoot: "/repo/app",
        worktrees: [
          { path: "/repo/app", head: "111", branch: "main", main: true, bare: false, detached: false, prunable: false },
        ],
      })
      .mockResolvedValueOnce({
        type: "worktree_created",
        path: "/repo/app-wt",
        branch: "feat/wt",
        repoRoot: "/repo/app",
      })
      .mockResolvedValueOnce({
        type: "worktree_list",
        repoRoot: "/repo/app",
        worktrees: [
          { path: "/repo/app", head: "111", branch: "main", main: true, bare: false, detached: false, prunable: false },
          { path: "/repo/app-wt", head: "111", branch: "feat/wt", main: false, bare: false, detached: false, prunable: false },
        ],
      })
      .mockResolvedValueOnce({
        type: "worktree_removed",
        workspace: "/repo/app",
        path: "/repo/app-wt",
      })
      .mockResolvedValueOnce({
        type: "worktree_list",
        repoRoot: "/repo/app",
        worktrees: [
          { path: "/repo/app", head: "111", branch: "main", main: true, bare: false, detached: false, prunable: false },
        ],
      });

    useRemoteStore.setState({
      locale: "en",
      place: { kind: "session", session: "s1", workspace: "/repo/app" },
      sendCommand,
      toast: vi.fn(),
    });

    try {
      const listed = await useRemoteStore.getState().listWorktrees();
      expect(listed).toHaveLength(1);
      expect(sendCommand).toHaveBeenNthCalledWith(1, { type: "worktree_list", workspace: "/repo/app" });

      const created = await useRemoteStore.getState().createWorktree("feat/wt", "/repo/app-wt");
      expect(created).toBe("/repo/app-wt");
      expect(sendCommand).toHaveBeenNthCalledWith(2, {
        type: "worktree_create",
        workspace: "/repo/app",
        branch: "feat/wt",
        path: "/repo/app-wt",
      });

      const removed = await useRemoteStore.getState().removeWorktreeByPath("/repo/app-wt", true);
      expect(removed).toBe(true);
      expect(sendCommand).toHaveBeenCalledWith({
        type: "worktree_remove",
        path: "/repo/app-wt",
        force: true,
      });
    } finally {
      useRemoteStore.setState(prev);
    }
  });
});
