//! Checks review drafts and reply navigation across independent turns.
import { expect, it, vi, beforeEach } from "vitest";
import { placeKey, useRemoteStore } from "~/transport/store";
import { submitComments, commentReply } from "./commentActions";
import { contextDivider } from "~/lib/conversation";
import { linkCommentFork, promoteDraftComments } from "~/transport/comments";

vi.mock("~/lib/theme", () => ({
  readStoredTheme: () => "auto",
  applyThemeToDom: () => "light",
}));
vi.mock("~/transport/comments", () => ({
  linkCommentFork: vi.fn(),
  promoteDraftComments: vi.fn(),
}));
const notes = ["blue", "red"].map((quote, i) => ({
  quote,
  id: "abcdefg" + i,
  group: "g",
  messages: ["fix"],
  resolved: false,
}));
const state = useRemoteStore.getState;
beforeEach(() => {
  vi.clearAllMocks();
  useRemoteStore.setState({
    ...useRemoteStore.getInitialState(),
    online: true,
    loadingThread: false,
    overview: {
      type: "overview",
      cursor: true,
      reachable: true,
      agents: [{ id: "codex", available: true }],
      workspaces: [
        {
          id: "/repo",
          chats: [{ id: "source", agent: "codex", label: "original" }],
        },
      ],
    },
    place: {
      kind: "session",
      session: "source",
      workspace: "/repo",
      agent: "codex",
    },
    rows: [{ kind: "human", key: "g", text: "original" }],
    draftTextByKey: {
      "session:source": "my question",
      "conversation:source": "another draft",
    },
    sendCommand: vi
      .fn()
      .mockResolvedValueOnce({ type: "refused" })
      .mockResolvedValue({ type: "done", session: "child" }),
  });
});
it("adds selected discussions once without sending, and links only the answer in that turn", () => {
  submitComments(notes, false);
  submitComments(notes, false);
  const text = state().draftTextByKey["session:source"];
  expect(text).toMatch(/my question[\s\S]*blue[\s\S]*red/);
  expect(text.split("blue")).toHaveLength(2);
  expect(state().sendCommand).not.toHaveBeenCalled();
  const human = { kind: "human", key: "q", text };
  const answer = { kind: "assistant", key: "a", text: "answer" };
  for (const note of notes) {
    expect(commentReply(note, [human, answer])).toBe("a");
    expect(
      commentReply(note, [human, { ...human, text: "next" }, answer]),
    ).toBeUndefined();
    expect(
      commentReply(note, [
        { ...human, text: "fork" + contextDivider + text },
        answer,
      ]),
    ).toBeUndefined();
  }
});
it("links only the accepted fork and preserves unrelated drafts", async () => {
  submitComments([notes[0]], true);
  const key = placeKey(state().place);
  const text = state().draftTextByKey[key];
  expect(text).toContain("blue");
  expect(state().place).toMatchObject({
    kind: "draft",
    branch: null,
    worktree: false,
  });
  expect(await state().sendPrompt(text)).toBe(false);
  expect(promoteDraftComments).not.toHaveBeenCalled();
  expect(linkCommentFork).not.toHaveBeenCalled();
  expect(await state().sendPrompt(text)).toBe(true);
  expect(promoteDraftComments).toHaveBeenCalledWith(key, "child");
  expect(linkCommentFork).toHaveBeenCalledWith("source", notes[0].id, "child");
  expect(state().draftTextByKey).toMatchObject({
    "session:source": "my question",
    "conversation:source": "another draft",
  });
});
it("can include a file comment in the first message before a session exists", () => {
  state().startDraft("/repo", "codex");
  submitComments(
    [{ ...notes[0], source: { kind: "file", path: "src/a.ts", line: 12 } }],
    false,
  );
  expect(state().draftTextByKey[placeKey(state().place)]).toContain(
    "src/a.ts:12",
  );
});

it("inserts a quote and comment into the existing draft without review metadata", async () => {
 const {insertQuote}=await import("./commentActions");
 const key=placeKey(state().place);
 state().setDraftText(key,"draft");
 insertQuote("a\nb","fix");
 expect(state().draftTextByKey[key]).toBe("draft\n\nfix");
 expect(state().quotesByKey[key]).toEqual(["a\nb"]);
 const send=vi.fn().mockResolvedValueOnce({type:"refused"}).mockResolvedValueOnce({type:"done"});
 useRemoteStore.setState({sendCommand:send});
 expect(await state().sendPrompt("draft\n\nfix")).toBe(false);
 expect(state().quotesByKey[key]).toEqual(["a\nb"]);
 expect(await state().sendPrompt("draft\n\nfix")).toBe(true);
 expect(send.mock.calls[1][0].text).toBe("> a\n> b\n\ndraft\n\nfix");
 expect(state().quotesByKey[key]).toEqual([]);
});

it("a side review edits only the side draft", async () => {
  const { createWorkspaceStore } = await import("~/transport/store");
  const side = createWorkspaceStore("/project").store;
  side.setState({place:{kind:"session",workspace:"/project",session:"side"}});
  const before = state().draftTextByKey;
  submitComments(notes, false, side);
  expect(side.getState().draftTextByKey[placeKey(side.getState().place)]).toContain("fix");
  expect(state().draftTextByKey).toBe(before);
});
