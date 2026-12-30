//! Stages cross-file refactorings and disk updates without overwriting unsaved work.
import { ChangeSet, Transaction, type Text, type TransactionSpec } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { diff } from "@codemirror/merge";
import type { Range } from "vscode-languageserver-protocol";
import type { Draft } from "../Editor";
import { offset } from "./positions";

export type Edit = { path: string; range: Range; text: string; expected?: string };
export type Patch = {
  path: string;
  draft: Draft;
  before: Text;
  next: Text;
  edits: Edit[];
  changes: ChangeSet;
};

export function changeDraft(draft: Draft, spec: TransactionSpec) {
  if (draft.view) draft.view.dispatch(spec);
  else {
    const tr = draft.state.update(spec);
    draft.state = tr.state;
    if (tr.docChanged) draft.mapLines?.(tr.startState.doc, tr.changes);
    draft.dirty = !draft.saved.eq(draft.state.doc);
  }
}

export function textChanges(before: string, after: string) {
  return diff(before, after, { timeout: 120 }).map(({ fromA, toA, fromB, toB }) => ({
    from: fromA,
    to: toA,
    insert: after.slice(fromB, toB),
  }));
}

export async function prepareEdits(
  edits: Edit[],
  load: (path: string) => Promise<Draft | null>,
  signal?: AbortSignal,
  zh = false,
) {
  const grouped = new Map<string, Edit[]>();
  for (const edit of edits) {
    const list = grouped.get(edit.path) ?? [];
    list.push(edit);
    grouped.set(edit.path, list);
  }
  const result: Patch[] = [];
  let remaining = 32 * 1024 * 1024;
  for (const [path, list] of grouped) {
    signal?.throwIfAborted();
    const draft = await load(path);
    signal?.throwIfAborted();
    if (!draft || draft.state.readOnly) throw new Error(path);
    const before = draft.state.doc;
    const spans = list
      .map(({ range: { start, end }, text, expected }) => {
        for (const p of [start, end]) {
          if (
            p.line < 0 ||
            p.line >= before.lines ||
            p.character < 0 ||
            p.character > before.line(p.line + 1).length
          )
            throw new Error(path);
        }
        if (expected !== undefined && expected !== before.line(start.line + 1).text) throw new Error(path);
        return { from: offset(before, start), to: offset(before, end), insert: text };
      })
      .sort((a, b) => a.from - b.from || a.to - b.to);
    if (spans.some((span, i) => span.to < span.from || (i > 0 && spans[i - 1].to > span.from)))
      throw new Error(path);
    const changes = ChangeSet.of(spans, before.length);
    const maxFile = 4 * 1024 * 1024;
    const tooLarge = () =>
      new Error(path + (zh ? " 修改后超过可打开的 4 MiB 上限" : " would exceed the 4 MiB editor limit"));
    if (changes.newLength > maxFile) throw tooLarge();
    const next = changes.apply(before);
    if (next.eq(before)) continue;
    const bytes =
      new TextEncoder().encode(next.toString()).length +
      (draft.original.includes("\r\n") ? next.lines - 1 : 0);
    if (bytes > maxFile) throw tooLarge();
    // Match text can be tiny while the retained source snapshots span gigabytes.
    remaining -= Math.max(bytes, draft.original.length);
    if (remaining < 0)
      throw new Error(
        zh ? "预览内容超过 32 MiB，请缩小修改范围" : "Preview exceeds 32 MiB. Narrow the change.",
      );
    result.push({ path, draft, before, next, edits: list, changes });
  }
  return result;
}

export function applyEdits(patches: Patch[]) {
  // No tab may change until every snapshot has been validated in the same event loop turn.
  for (const { draft, path, before } of patches) {
    if (
      draft.path !== path ||
      draft.state.doc !== before ||
      draft.busy ||
      draft.state.readOnly ||
      draft.conflict !== undefined
    )
      throw new Error(path);
  }
  for (const { draft, changes } of patches)
    changeDraft(draft, { changes, annotations: isolateHistory.of("full"), userEvent: "input.refactor" });
}

export function updateFromDisk(draft: Draft, disk: string) {
  draft.conflict = undefined;
  if (disk === draft.original) return;
  const before = draft.state.doc;
  const saved = draft.state.toText(disk);
  if (draft.dirty && !before.eq(saved)) {
    draft.conflict = disk;
    return;
  }
  draft.original = disk;
  draft.saved = saved;
  draft.dirty = false;
  draft.error = "";
  if (before.eq(saved)) return;
  draft.review ??= before;
  if (draft.review.eq(saved)) draft.review = undefined;
  changeDraft(draft, {
    changes: textChanges(before.toString(), saved.toString()),
    annotations: Transaction.addToHistory.of(false),
  });
}
