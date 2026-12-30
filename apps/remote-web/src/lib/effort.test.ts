//! Protects the distinction between Codex standard and advanced reasoning.
import { expect, it } from "vitest";
import { normalizeTuningGroup } from "./protocol";
import { getCopy } from "./i18n";

it("gives each native reasoning level a distinct name", () => {
  for (const locale of ["zh", "en"] as const) {
    const labels = getCopy(locale).efforts;
    expect(new Set(["low", "medium", "high", "xhigh", "persistent", "max", "ultra"].map(id => labels[id]))).toHaveLength(7);
  }
});

it("does not mark the first option as selected when the agent reports no current level", () => {
  expect(normalizeTuningGroup({ items: ["low", "medium"] })?.now).toBe("");
});
