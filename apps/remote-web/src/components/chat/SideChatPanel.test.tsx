//! Verifies SideChatPanel renders isolated Q&A history and dispatches side_chat without polluting main rows.
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { useRemoteStore } from "~/transport/store";

vi.mock("~/lib/theme", () => ({ readStoredTheme: () => "auto", applyThemeToDom: () => "light" }));

import { SideChatPanelBody } from "./SideChatPanel";

describe("SideChatPanel", () => {
  it("renders isolated side-chat entries and selection context without touching main rows", () => {
    const state = useRemoteStore.getInitialState();
    const before = { ...state };
    try {
      state.locale = "en";
      state.online = true;
      state.place = { kind: "session", session: "s-main", workspace: "/repo/app" };
      state.sideChatSelection = "const x = compute(a);";
      state.sideChatBySession = {
        "s-main": [
          {
            id: "sc-1",
            session: "s-main",
            question: "What is the complexity of compute?",
            selection: "const x = compute(a);",
            answer: "It runs in O(n log n) because it sorts input entries once.",
            model: "claude-sonnet",
            createdAtMs: 1_700_000_000_000,
          },
        ],
      };

      const html = renderToStaticMarkup(<SideChatPanelBody />);
      expect(html).toContain("Side Q&amp;A");
      expect(html).toContain("const x = compute(a);");
      expect(html).toContain("What is the complexity of compute?");
      expect(html).toContain("It runs in O(n log n)");
      expect(html).toContain("claude-sonnet");
    } finally {
      Object.assign(state, before);
    }
  });

  it("shows a clear empty hint when no active session is selected", () => {
    const state = useRemoteStore.getInitialState();
    const before = { ...state };
    try {
      state.locale = "zh";
      state.place = { kind: "draft", workspace: "/repo/app", agent: "cursor" };
      state.sideChatBySession = {};

      const html = renderToStaticMarkup(<SideChatPanelBody />);
      expect(html).toContain("请先打开一个会话再发起侧边问答。");
    } finally {
      Object.assign(state, before);
    }
  });

  it("wires askSideChat to side_chat command and stores reply separately from main transcript rows", async () => {
    const prevState = useRemoteStore.getState();
    const sendCommand = vi.fn().mockResolvedValue({
      type: "side_chat_reply",
      session: "s-42",
      id: "sc-9",
      question: "Explain lock scope",
      selection: "mutex.lock()",
      answer: "The guard drops at the end of the inner block.",
      model: "gpt-5",
      createdAtMs: 1234,
    });
    useRemoteStore.setState({
      place: { kind: "session", session: "s-42", workspace: "/repo/app" },
      rows: [{ key: "r1", kind: "human", text: "main thread prompt" }],
      sideChatBySession: {},
      sendCommand,
    });

    try {
      const entry = await useRemoteStore.getState().askSideChat("Explain lock scope", "mutex.lock()");
      expect(sendCommand).toHaveBeenCalledWith({
        type: "side_chat",
        session: "s-42",
        question: "Explain lock scope",
        selection: "mutex.lock()",
      });
      expect(entry?.answer).toBe("The guard drops at the end of the inner block.");
      expect(useRemoteStore.getState().sideChatBySession["s-42"]).toHaveLength(1);
      // Main conversation transcript remains completely untouched.
      expect(useRemoteStore.getState().rows).toEqual([
        { key: "r1", kind: "human", text: "main thread prompt" },
      ]);
    } finally {
      useRemoteStore.setState(prevState);
    }
  });
});
