//! A visible prompt must never replace a local edit or copy unrelated terminal output.
import { expect, test } from "vitest";
import { codexDraft } from "./terminalDraft";
test("reads only a current Codex prompt and ignores placeholders and history",()=>{
  expect(codexDraft("› old\n• done\n› hello 世界\n\n  GPT-6 · ~/repo")).toBe("hello 世界");
  expect(codexDraft("› old\n• done\n  GPT-6 · ~/repo")).toBeNull();
  expect(codexDraft("› Ask Codex to do anything\n\n  GPT-6 · ~/repo")).toBeNull();
  expect(codexDraft("› [Image #1] text\n\n  GPT-6 · ~/repo")).toBe("[Image #1] text");
});

test("draft thumbnails use a blob allowed by the workspace image policy", async () => {
  const { draftThumbnail } = await import("./terminalDraft");
  const url = draftThumbnail("/9j/2Q==");
  expect(url).toMatch(/^blob:/);
  URL.revokeObjectURL(url!);
  expect(draftThumbnail("not-valid!")).toBeNull();
});
