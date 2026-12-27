import { expect, test } from "vitest";
import { slashFilter } from "./slash";
test("namespaced and project commands accept arguments without reopening the menu", () => {
  expect(slashFilter("/prompts:review_2")).toBe("prompts:review_2");
  expect(slashFilter("/review ")).toBeNull();
  expect(slashFilter("/review file")).toBeNull();
  expect(slashFilter("/")).toBe("");
});
