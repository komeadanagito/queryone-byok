//! Tracks line breakpoints through edits and highlights the selected paused instruction.
import { useLayoutEffect, useMemo } from "react";
import { Decoration, EditorView, gutter, GutterMarker, keymap } from "@codemirror/view";
import type { DocumentsModel } from "../useDocuments";
import type { Draft } from "../Editor";
import { useEditorExtension } from "../project/extension";
import type { DebugSession } from "./session";

class Dot extends GutterMarker {
  constructor(
    readonly line: number,
    readonly active: boolean,
    readonly zh: boolean,
    readonly verified?: boolean,
    readonly reason?: string,
  ) {
    super();
  }
  eq(other: Dot) {
    return (
      other.active === this.active &&
      other.line === this.line &&
      other.zh === this.zh &&
      other.verified === this.verified &&
      other.reason === this.reason
    );
  }
  toDOM() {
    const el = document.createElement("span");
    el.dataset.line = String(this.line);
    el.dataset.active = String(this.active);
    if (this.active && this.verified != null) el.dataset.verified = String(this.verified);
    el.title =
      (this.active ? (this.zh ? "移除断点" : "Remove breakpoint") : this.zh ? "添加断点" : "Add breakpoint") +
      " (F9)";
    if (this.active && this.verified === false) {
      el.title += "\n" + (this.reason || (this.zh ? "断点尚未生效" : "Breakpoint not bound yet"));
    }
    return el;
  }
}
export function useBreakpoints(session: DebugSession, docs: DocumentsModel, zh: boolean) {
  const draft = docs.local && !docs.rendered ? docs.editing : undefined;
  // Hidden tabs have no EditorView, but still receive refactorings and Agent edits.
  useLayoutEffect(() => {
    if (!docs.local) return;
    const mapped: Draft[] = [];
    for (const file of docs.drafts.values()) {
      if (!file || file.state.readOnly) continue;
      mapped.push(file);
      file.mapLines = (before, changes) => {
        const previous = session.breakpoints[file.path];
        if (!previous?.length) return;
        const next = previous
          .filter((n) => n <= before.lines && n > 0)
          .map((n) => file.state.doc.lineAt(changes.mapPos(before.line(n).from, 1)).number);
        if (next.length !== previous.length || next.some((line, i) => line !== previous[i]))
          session.setLines(file.path, next);
      };
    }
    return () => {
      for (const file of mapped) file.mapLines = undefined;
    };
  }, [docs.drafts, docs.tabs, docs.local, docs.editing, session]);
  const path = draft?.path;
  const lines = path ? session.breakpoints[path] : undefined;
  const bindings = session.bindings;
  const location = session.inspection?.location;
  const selected = location?.path === path ? location?.range?.start.line : undefined;
  const extension = useMemo(() => {
    if (!path || !/\.(?:[mc]?[jt]sx?|pyw?|rs|go|h|hpp|cpp|c|cc|cxx)$/i.test(path)) return;
    const points = new Set(lines);
    const verified = new Map<number, boolean>();
    const reasons = new Map<number, string>();
    for (const binding of bindings) {
      if (binding.path !== path) continue;
      const { line, point } = binding;
      verified.set(line, point.verified || !!verified.get(line));
      if (point.message && point.message !== "breakpoint.provisionalBreakpoint")
        reasons.set(line, point.message);
    }
    return [
      gutter({
        class: "ide-breakpoints",
        initialSpacer: () => new Dot(0, false, zh),
        lineMarker(view, line) {
          const n = view.state.doc.lineAt(line.from).number;
          return new Dot(n, points.has(n), zh, verified.get(n), reasons.get(n));
        },
        lineMarkerChange: () => true,
        domEventHandlers: {
          mousedown(view, line, event) {
            if (!(event instanceof MouseEvent) || event.button !== 0) return false;
            event.preventDefault();
            session.toggle(path, view.state.doc.lineAt(line.from).number);
            return true;
          },
        },
      }),
      keymap.of([
        {
          key: "F9",
          run: (view) => {
            session.toggle(path, view.state.doc.lineAt(view.state.selection.main.head).number);
            return true;
          },
        },
      ]),
      EditorView.decorations.of((view) => {
        if (selected == null || selected >= view.state.doc.lines) return Decoration.none;
        return Decoration.set([
          Decoration.line({ class: "ide-paused-line" }).range(view.state.doc.line(selected + 1).from),
        ]);
      }),
    ];
  }, [session, lines, bindings, path, selected, zh]);
  useEditorExtension(draft, extension);
}
