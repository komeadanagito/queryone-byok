//! Keeps attached editor excerpts minimal and readable before the user sends them.
import { EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { sourceContext, failureContext } from "./context";

test("only the selected unsaved range, matching problems and real document coordinates are attached", () => {
  const state = EditorState.create({
    doc: "other\n  player.jump()\nprivate",
    selection: { anchor: 21, head: 8 },
  });
  const diagnostic = {
    message: "Missing argument",
    code: 2554,
    range: { start: { line: 1, character: 9 }, end: { line: 1, character: 12 } },
  };
  const quote = sourceContext(
    { path: "src/game.ts", dirty: true, state },
    [
      { path: "src/game.ts", diagnostic },
      { path: "src/other.ts", diagnostic: { ...diagnostic, message: "Unrelated" } },
    ],
    true,
  );
  expect(quote).toContain("src/game.ts:2:3");
  expect(quote).toContain("未保存");
  expect(quote).toContain("player.jump()");
  expect(quote).toContain("2554");
  expect(quote).toContain("Missing argument");
  expect(quote).not.toMatch(/other|private|Unrelated/);
});

test("a cursor alone includes bounded local context near the correct line", () => {
  const state = EditorState.create({
    doc: "secret\n" + "a\n".repeat(200) + "x = 2\n" + "a\n".repeat(200) + "secret",
    selection: { anchor: 408 },
  });
  const quote = sourceContext({ path: "index.py", state, dirty: false }, [], false);
  expect(quote).toContain("index.py:202:2");
  expect(quote).toContain("x = 2");
  expect(quote).not.toContain("secret");
});

test("long test output preserves the actual command and failure, with no terminal color escapes", () => {
  const quote = failureContext(
    "› npm run test\n" + "ok\n".repeat(26000) + "\x1b[31merror\x1b[0m",
    7,
    "",
    true,
  );
  expect(quote).toContain("npm run test");
  expect(quote).toContain("error");
  expect(quote).toContain("7");
  expect(quote).not.toContain("\x1b");
  expect(quote.length).toBeLessThan(16000);
});
