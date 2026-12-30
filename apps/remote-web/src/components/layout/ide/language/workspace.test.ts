//! Protects inactive buffers, stale diagnostics and the project boundary during LSP operations.
import { expect, it, vi } from "vitest";
import { LSPClient } from "@codemirror/lsp-client";
import { createDraft } from "../Editor";
import { changeDraft } from "../project/edits";
import { fileUri, rangeAt } from "../project/positions";
import { TabWorkspace, projectEdits } from "./workspace";
import { languageFor } from "./tools";
vi.mock("~/transport/store", () => ({}));
vi.mock("../../Files", () => ({}));

const root = "E:/game";
const uri = fileUri(root, "main.ts");
const draft = (path = "main.ts") => createDraft(root, path, "const a=1", () => {}, [], false, true);

it("keeps unsaved background tabs synchronized, closes removed tabs and increments file versions", () => {
  const client = new LSPClient();
  const a = draft();
  const b = draft("other.ts");
  const py = draft("test.py");
  const map = new Map([
    [a.path, a],
    [b.path, b],
    [py.path, py],
  ]);
  const open = vi.spyOn(client, "didOpen");
  const close = vi.spyOn(client, "didClose");
  const workspace = new TabWorkspace(client, root, "typescript", map);
  workspace.reconcile();
  expect(open).toHaveBeenCalledTimes(2);
  expect(workspace.getFile("file:///E:/game/main.ts")?.doc.toString()).toEqual("const a=1");
  changeDraft(a, { changes: { from: 9, insert: "0" } });
  const update = workspace.syncFiles();
  expect(update).toHaveLength(1);
  expect(update[0].prevDoc.toString()).toEqual("const a=1");
  expect(update[0].file.doc.toString()).toEqual("const a=10");
  expect(workspace.syncFiles()).toHaveLength(0);
  map.delete(a.path);
  workspace.reconcile();
  expect(close).toHaveBeenCalledWith(uri);
  map.set(a.path, draft());
  workspace.reconcile();
  expect(workspace.getFile(uri)!.version).toBeGreaterThan(update[0].file.version);
});

it("never applies server resource operations, mismatched versions or out-of-project changes", () => {
  const range = rangeAt(0, 6, 7);
  const edit = { range, newText: "score" };
  expect(projectEdits(root, { changes: { [uri]: [edit] } }, () => 1)).toEqual([
    { path: "main.ts", range, text: "score" },
  ]);
  expect(() => projectEdits(root, { changes: { "file:///etc/profile": [edit] } }, () => 1)).toThrow();
  expect(() => projectEdits(root, { documentChanges: [{ kind: "delete", uri }] }, () => 1)).toThrow();
  expect(() =>
    projectEdits(root, { documentChanges: [{ textDocument: { uri, version: 2 }, edits: [edit] }] }, () => 3),
  ).toThrow();
});

it("selects language-specific services and distinguishes React documents", () => {
  expect(languageFor("src/view.tsx")).toMatchObject({ id: "typescriptreact", tool: "typescript" });
  expect(languageFor("api.mjs")?.id).toBe("javascript");
  expect(languageFor("engine.rs")?.tool).toBe("rust");
  expect(languageFor("main.go")?.tool).toBe("go");
  expect(languageFor("app.py")?.tool).toBe("python");
  expect(languageFor("main.c")?.id).toBe("c");
  expect(languageFor("lib.hpp")?.id).toBe("cpp");
  expect(languageFor("data.png")).toBeUndefined();
});
