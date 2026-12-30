//! Checks that chat previews and the full diff point at the same lines, even after a deletion.
import { expect, it } from "vitest";
import { readPatch } from "./patch";

it("keeps separate old and new numbers, ignores file headers in stats, and points at the first edit", () => {
  const patch = readPatch([
    "diff --git a/server.js b/server.js", "--- a/server.js", "+++ b/server.js",
    "@@ -101,3 +101,4 @@ fn", " context", "-old", "+new", "+++ additional", " tail",
    "@@ -155,2 +156 @@ fn", "-removed", " end", "\\ No newline at end of file",
  ].join("\r\n"), "server.js");
  expect(patch.added).toBe(2);
  expect(patch.removed).toBe(2);
  expect(patch.firstLine).toBe(102);
  expect(patch.lines.map(({ number, sign, text }) => [number, sign, text])).toEqual([
    [101, " ", "context"], [102, "-", "old"], [102, "+", "new"], [103, "+", "++ additional"],
    [104, " ", "tail"], [155, "-", "removed"], [156, " ", "end"],
  ]);
  expect(patch.lines[5].gap).toBe(51);
});

it("never invents line numbers for replacement fragments or treats tool output as a patch", () => {
  const patch = readPatch("@@ -1 +1 @@\n-old\n+new", "foo.py", true);
  expect(patch.lines.map(l => l.number)).toEqual([undefined, undefined]);
  expect(patch.firstLine).toBeUndefined();
  expect(readPatch("warning\n+not a change\n-ok", "foo.py").lines).toEqual([]);
});

it("understands empty-side ranges, literal blank lines, deletion anchors and separate files", () => {
  const add = readPatch("@@ -0,0 +1,2 @@\n+first\n+\n", "a");
  expect(add.firstLine).toBe(1);
  expect(add.lines[1].text).toBe("");
  const del = readPatch("@@ -10,2 +9,0 @@\n-before\n-removed\n", "a");
  expect(del.firstLine).toBe(10);
  const files = readPatch("diff --git a/one b/one\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/two b/two\n@@ -0,0 +1 @@\n+more");
  expect(files.lines.map(line => line.file)).toEqual(["one", "one", "two"]);
});
