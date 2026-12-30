//! Verifies historical highlighting is possible only where the recorded patch matches today's text.
import { Text } from "@codemirror/state";
import { expect, it } from "vitest";
import { chatDiffBase } from "./chatDiff";

const change = {
  path: "demo.ts",
  diff: "@@ -2,2 +2,3 @@\n before\n-old\n+one\n+two\n@@ -6,2 +7,1 @@\n-removed\n after\n",
};
const now = Text.of(["current", "before", "one", "two", "x", "y", "after", ""]);

it("compares only the edits the Agent made, keeping unrelated changes and the original line ending", () => {
  expect(chatDiffBase(now, change)?.toString()).toBe("current\nbefore\nold\nx\ny\nremoved\nafter\n");
  expect(now.toString()).toBe("current\nbefore\none\ntwo\nx\ny\nafter\n");
});

it("skips partial, stale, out-of-range and ambiguous historical patches", () => {
  for (const patch of [
    { ...change, truncated:true },
    { ...change, fragment:true },
    { ...change, diff:change.diff.replace("+two", "+edited") },
    { ...change, diff:change.diff.replace(" after", " different") },
    { ...change, diff:change.diff.replace("+7,1", "+80,1") },
    { ...change, diff:change.diff.replace(" after\n", "") },
    { ...change, diff:"@@ -1 +0,0 @@\n-old\n" },
    { ...change, diff:"not a patch" },
  ]) expect(chatDiffBase(now, patch)).toBeUndefined();
});
