//! Verifies preview safety when editor buffers or disk files change mid-operation.
import { describe, expect, it, vi } from "vitest";
vi.mock("~/transport/store", () => ({}));
vi.mock("../../Files", () => ({}));
import { createDraft } from "../Editor";
import { applyEdits, prepareEdits, changeDraft, updateFromDisk, type Edit } from "./edits";
import { projectFile, fileUri, point, offset } from "./positions";
import { undo } from "@codemirror/commands";

const file = (path: string, text: string) => createDraft("E:/游戏", path, text, () => {}, [], true, true);
const rename = (path: string): Edit => ({
  path,
  range: { start: { line: 1, character: 2 }, end: { line: 1, character: 6 } },
  text: "hop",
  expected: "🌞jump()",
});

describe("project edits", () => {
  it("syncing upstream changes preserves the selected words when lines move", () => {
    const draft = file("a", "first\nselected text\nlast");
    changeDraft(draft, { selection: { anchor: 14, head: 6 } });
    updateFromDisk(draft, "// extra\nfirst\nselected text\nlast updated");
    const selection = draft.state.selection.main;
    expect(draft.state.sliceDoc(selection.from, selection.to)).toBe("selected");
    expect(selection.head).toBeLessThan(selection.anchor);
    expect(draft.state.doc.lineAt(selection.head).number).toBe(3);
    expect(draft.dirty).toBe(false);
  });
  it("stopping preview immediately stops loading new files and leaves every draft clean", async () => {
    const abort = new AbortController();
    const draft = file("a", "line\n🌞jump()");
    const fetch = vi.fn(async () => {
      abort.abort();
      return draft;
    });
    await expect(prepareEdits([rename("a"), rename("b")], fetch, abort.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(draft.dirty).toBe(false);
  });

  it("an oversized replacement is refused before staging edits or allocating the preview", async () => {
    const draft = file("a", "a\n🌞jump()");
    await expect(
      prepareEdits([{ ...rename("a"), text: "x".repeat(4 * 1024 * 1024) }], async () => draft),
    ).rejects.toThrow(/4 MiB/);
    expect(draft.state.doc.toString()).toBe("a\n🌞jump()");
  });
  it("previews on top of unsaved text and commits one undoable transaction per tab without saving", async () => {
    const a = file("a.ts", "// draft\r\n🌞jump()\r\n");
    const b = file("b.ts", "B\n🌞jump()");
    changeDraft(a, { changes: { from: 0, insert: "x" } });
    const patches = await prepareEdits([rename("a.ts"), rename("b.ts")], async (path) =>
      path === a.path ? a : b,
    );
    expect(a.state.doc.toString()).toContain("jump");
    expect(patches.map((p) => p.next.toString())).toEqual(["x// draft\n🌞hop()\n", "B\n🌞hop()"]);
    applyEdits(patches);
    expect([a.dirty, b.dirty]).toEqual([true, true]);
    expect(a.original).toBe("// draft\r\n🌞jump()\r\n");
    expect(
      undo({
        state: a.state,
        dispatch: (tr) => {
          a.state = tr.state;
        },
      }),
    ).toBe(true);
    expect(a.state.doc.toString()).toBe("x// draft\n🌞jump()\n");
  });

  it("refuses the entire edit if even the last previewed file becomes stale or busy", async () => {
    const a = file("a", "A\n🌞jump()");
    const b = file("b", "B\n🌞jump()");
    const patches = await prepareEdits([rename("a"), rename("b")], async (path) => (path === "a" ? a : b));
    b.busy = true;
    expect(() => applyEdits(patches)).toThrow(/b/);
    b.busy = false;
    changeDraft(b, { changes: { from: 0, insert: "!" } });
    expect(() => applyEdits(patches)).toThrow(/b/);
    expect(a.dirty).toBe(false);
    expect(a.state.doc.toString()).toBe("A\n🌞jump()");
  });

  it("rejects overlapping, stale, out-of-bounds and inaccessible edits", async () => {
    const a = file("a", "A\n🌞jump()");
    await expect(prepareEdits([rename("a"), rename("a")], async () => a)).rejects.toThrow(/a/);
    await expect(prepareEdits([rename("a")], async () => file("a", "A\n🌞move()"))).rejects.toThrow(/a/);
    await expect(prepareEdits([rename("a")], async () => file("a", "A"))).rejects.toThrow(/a/);
    await expect(prepareEdits([rename("a")], async () => null)).rejects.toThrow(/a/);
  });

  it("refreshes a clean file once, retains the previous version for review and protects unsaved edits", () => {
    const a = file("a", "old\n");
    updateFromDisk(a, "agent\n");
    expect(a.state.doc.toString()).toBe("agent\n");
    expect(a.review?.toString()).toBe("old\n");
    expect(a.dirty).toBe(false);
    updateFromDisk(a, "agent\n");
    expect(a.review?.toString()).toBe("old\n");
    changeDraft(a, { changes: { from: 0, insert: "mine " } });
    updateFromDisk(a, "newest\n");
    expect(a.state.doc.toString()).toBe("mine agent\n");
    expect(a.original).toBe("agent\n");
    expect(a.conflict).toBe("newest\n");
    updateFromDisk(a, "agent\n");
    expect(a.conflict).toBeUndefined();
    expect(a.dirty).toBe(true);
  });

  it("maps UTF-16 positions and equivalent Windows URIs without accepting sibling projects", () => {
    const root = "E:\\My #游戏";
    const uri = fileUri(root, "lib/hello %.ts");
    expect(projectFile(root, uri)).toBe("lib/hello %.ts");
    expect(projectFile(root, "file:///E:/My%20%23%E6%B8%B8%E6%88%8F/test.ts")).toBe("test.ts");
    expect(projectFile(root, fileUri(root + "-two", "test.ts"))).toBeNull();
    expect(projectFile(root, uri.replace("lib", ".."))).toBeNull();
    expect(projectFile("/src", "https://x/src/file")).toBeNull();
    expect(projectFile("/src", "file://another-host/src/file")).toBeNull();
    const doc = file("x", "xy\r\n🌍test").state.doc;
    expect(point(doc, 5)).toEqual({ line: 1, character: 2 });
    expect(offset(doc, { line: 1, character: 2 })).toBe(5);
  });
});
