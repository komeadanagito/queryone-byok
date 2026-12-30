//! Covers exact source boundaries for generated insertions.
import { expect, test } from "vitest";
import { insertion, codeWindow } from "./suggestion";
import { Text } from "@codemirror/state";

test("insertion preserves indentation and the existing suffix when the provider includes a code fence", () => {
  expect(insertion("\x60\x60\x60ts\n  return 42;\n\x60\x60\x60", "\n", ";\n}")).toBe("  return 42");
  expect(insertion(" next", "first", "")).toBe(" next");
  expect(insertion("const n = 42;", "const n = ", ";")).toBe("42");
  expect(insertion(" ", "", "")).toBe("");
});

test("a bounded cursor window never splits a unicode pair at its outer boundaries", () => {
  const before = "secret" + "🦀".repeat(8000) + "x";
  const after = "x" + "💡".repeat(8000) + "secret";
  const excerpt = codeWindow(Text.of([before + after]), before.length);
  expect(excerpt.before).toMatch(/^(?:🦀)+x$/u);
  expect(excerpt.after).toMatch(/^x(?:💡)+$/u);
  expect(excerpt.before.length + excerpt.after.length).toBeLessThanOrEqual(8000);
});
