//! Maps saved Git hunks and live editor changes to the gutter while edits and undo move lines.
import { Chunk } from "@codemirror/merge";
import { RangeSet, StateEffect, StateField, type Range, type Text } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutterLineClass } from "@codemirror/view";
import type { Change } from "./changes";

class Stripe extends GutterMarker {
  constructor(readonly elementClass: string) {
    super();
  }
}

export const setChanges = StateEffect.define<Change[]>();
export const savedDocument = StateEffect.define<Text>();

const savedLines = StateField.define({
  create: () => ({ lines: Decoration.none, marks: RangeSet.empty as RangeSet<Stripe> }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(setChanges)) continue;
      const lines: Range<Decoration>[] = [];
      const marks: Range<Stripe>[] = [];
      for (const { line, kind } of effect.value) {
        const pos = tr.newDoc.line(Math.min(line, tr.newDoc.lines)).from;
        lines.push(Decoration.line({ class: "ide-line-" + kind }).range(pos));
        marks.push(new Stripe("ide-mark-" + kind).range(pos));
      }
      return { lines: Decoration.set(lines, true), marks: RangeSet.of(marks, true) };
    }
    return tr.docChanged ? { lines: value.lines.map(tr.changes), marks: value.marks.map(tr.changes) } : value;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.lines),
    gutterLineClass.from(field, (value) => value.marks),
  ],
});

const unsaved = new Stripe("ide-unsaved-line");
const editing = StateField.define<{ base: Text; chunks: readonly Chunk[] }>({
  create: (state) => ({ base: state.doc, chunks: [] }),
  update(value, tr) {
    for (const effect of tr.effects) {
      if (!effect.is(savedDocument)) continue;
      const base = effect.value;
      // A save may finish after the next edit. Keep highlighting that edit against the saved snapshot.
      return base === value.base
        ? value
        : { base, chunks: base.eq(tr.newDoc) ? [] : Chunk.build(base, tr.newDoc) };
    }
    if (!tr.docChanged) return value;
    return { base: value.base, chunks: Chunk.updateB(value.chunks, value.base, tr.newDoc, tr.changes) };
  },
  provide: (field) =>
    gutterLineClass.compute([field], (state) => {
      const marks: Range<Stripe>[] = [];
      const { doc } = state;
      for (const chunk of state.field(field).chunks) {
        const first = doc.lineAt(Math.min(doc.length, chunk.fromB));
        const last = doc.lineAt(Math.min(doc.length, chunk.endB));
        for (let i = first.number; i <= last.number; i++) marks.push(unsaved.range(doc.line(i).from));
      }
      return RangeSet.of(marks);
    }),
});

export const markers = [savedLines, editing];
