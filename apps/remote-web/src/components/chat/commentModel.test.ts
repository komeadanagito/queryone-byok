//! Checks that review requests preserve location and exclude personal highlights.
import { expect, it } from "vitest";
import { formatComment, pendingComments, type Note } from "./commentModel";

const note: Note = {
  id: "abc",
  group: "a",
  quote: "red\nblue",
  messages: ["why?", "fix it"],
  resolved: false,
};
it("only open discussions can be included in batch feedback", () => {
  expect(pendingComments([note, { ...note, resolved: true }, { ...note, highlight: true }])).toEqual([note]);
});
it("preserves the selected version, line range and all replies", () => {
  expect(
    formatComment({ ...note, source: { kind: "diff", path: "main.ts", line: 2, end: 4, side: "old" } }),
  ).toBe(JSON.stringify("main.ts:2-4 (old)\nred\nblue")+" why?\nfix it");
});
it("includes the DOM selector and URL for webpage feedback", () => {
  expect(
    formatComment({ ...note, source: { kind: "web", path: "https://example.com", selector: "nav > a" } }),
  ).toContain("https://example.com\\nnav > a");
});
it("keeps a multiline chat quote and the first editable comment on one line", () => {
  expect(formatComment(note)).toBe(JSON.stringify(note.quote) + " why?\nfix it");
});
