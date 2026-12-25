//! Verifies InboxBanner extracts waiting sessions across workspaces and renders 1-click jump chips.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { OverviewPayload } from "~/lib/protocol";
import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

import { collectWaitingSessions, InboxBanner } from "./InboxBanner";

describe("InboxBanner", () => {
  it("collects waiting sessions across all workspaces ordered by most recent first", () => {
    const overview: OverviewPayload = {
      type: "overview",
      reachable: true,
      workspaces: [
        {
          id: "/repo/alpha",
          title: "alpha",
          chats: [
            { id: "s1", label: "Idle chat", state: "idle", updatedAt: 300 },
            { id: "s2", label: "Run migration", state: "waiting", updatedAt: 100, agent: "codex" },
          ],
        },
        {
          id: "/repo/beta",
          title: "beta",
          chats: [
            { id: "s3", label: "Deploy check", state: "waiting", updatedAt: 250, agent: "claude_code" },
            { id: "s4", label: "Working", state: "running", updatedAt: 400 },
          ],
        },
      ],
    };

    const waiting = collectWaitingSessions(overview);
    expect(waiting.map((item) => item.sessionId)).toEqual(["s3", "s2"]);
    expect(waiting[0]).toMatchObject({
      sessionId: "s3",
      label: "Deploy check",
      workspaceTitle: "beta",
      agent: "claude_code",
    });
  });

  it("renders nothing when no sessions await user input", () => {
    const state = useRemoteStore.getInitialState();
    const before = { ...state };
    try {
      state.overview = {
        type: "overview",
        reachable: true,
        workspaces: [{ id: "/repo/a", chats: [{ id: "s1", label: "Done", state: "idle" }] }],
      };
      expect(renderToStaticMarkup(<InboxBanner />)).toBe("");
    } finally {
      Object.assign(state, before);
    }
  });

  it("renders a compact pinned bar with jump buttons for all waiting sessions", () => {
    const state = useRemoteStore.getInitialState();
    const before = { ...state };
    try {
      state.locale = "en";
      state.place = { kind: "session", session: "s2", workspace: "/repo/alpha" };
      state.overview = {
        type: "overview",
        reachable: true,
        workspaces: [
          {
            id: "/repo/alpha",
            title: "alpha",
            chats: [{ id: "s2", label: "Approve bash", state: "waiting", updatedAt: 100 }],
          },
          {
            id: "/repo/beta",
            title: "beta",
            chats: [{ id: "s3", label: "Pick option", state: "waiting", updatedAt: 200 }],
          },
        ],
      };

      const html = renderToStaticMarkup(<InboxBanner />);
      expect(html).toContain("2 threads awaiting input");
      expect(html).toContain("Pick option");
      expect(html).toContain("Approve bash");
      expect(html).toContain('aria-current="true"');
    } finally {
      Object.assign(state, before);
    }
  });
});
