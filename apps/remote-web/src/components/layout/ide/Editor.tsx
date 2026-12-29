//! Preserves each file's edit history, disk snapshot, cursor and scroll position across tabs.
import { useLayoutEffect, useEffect, useReducer, useRef, useState } from "react";
import { Compartment, EditorState, StateEffect, StateField, type Text } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type DecorationSet,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
} from "@codemirror/autocomplete";
import { gotoLine, highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { useRemoteStore } from "~/transport/store";
import { preview } from "../Files";
import { language } from "../IdeFile";
import { parser, syntax } from "../ideSyntax";
import { changeBlocks, changedLines, type Change } from "./changes";

const fileSyntax = new Compartment();
const setChanges = StateEffect.define<Change[]>();
const markers = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, transaction) {
    for (const effect of transaction.effects) {
      if (!effect.is(setChanges)) continue;
      const doc = transaction.newDoc;
      return Decoration.set(
        effect.value.map(({ line, kind }) =>
          Decoration.line({ class: "ide-line-" + kind }).range(doc.line(Math.min(line, doc.lines)).from),
        ),
        true,
      );
    }
    return value.map(transaction.changes);
  },
  provide: (field) => EditorView.decorations.from(field),
});

export async function loadDraft(
  root: string,
  path: string,
  refresh: () => void,
  zh: boolean,
  writable: boolean,
) {
  const data = await preview(path);
  if (!data || data.truncated || data.contentType.startsWith("image/")) return null;
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(
    Uint8Array.from(atob(data.bodyBase64), (c) => c.charCodeAt(0)),
  );
  if (text.includes("\0")) return null;
  return createDraft(root, path, text, refresh, await parser(path).catch(() => []), zh, writable);
}

export type Draft = {
  path: string;
  language: string;
  state: EditorState;
  saved: Text;
  original: string;
  busy: boolean;
  dirty: boolean;
  error: string;
  scroll: number;
  left: number;
  indent: string;
  cursor?: () => void;
  save: () => void;
};

function createDraft(
  root: string,
  path: string,
  original: string,
  refresh: () => void,
  grammar: Awaited<ReturnType<typeof parser>>,
  zh: boolean,
  writable: boolean,
): Draft {
  function save() {
    if (draft.busy || !draft.dirty) return;
    const snapshot = draft.state.doc;
    const text = snapshot.toString().replaceAll("\n", draft.original.includes("\r\n") ? "\r\n" : "\n");
    draft.busy = true;
    refresh();
    window.frameElement?.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: {
          action: "save",
          value: {
            root,
            path: draft.path,
            original: draft.original,
            text,
            resolve(ok: boolean, reason?: string) {
              draft.busy = false;
              draft.error = ok ? "" : reason || "unknown";
              if (ok) {
                draft.original = text;
                draft.saved = snapshot;
                draft.dirty = !draft.state.doc.eq(snapshot);
                const store = useRemoteStore.getState();
                if (store.place?.workspace === root) void store.refreshGit();
              }
              refresh();
            },
          },
        },
      }),
    );
  }
  const indent =
    /^( {1,8}|\t)\S/m.exec(original)?.[1] ?? (/\.(py|rs|go|java|cpp|cs|sh)$/i.test(path) ? "    " : "  ");
  const state = EditorState.create({
    doc: original,
    extensions: [
      EditorView.updateListener.of((update) => {
        draft.state = update.state;
        if (update.selectionSet || update.docChanged) draft.cursor?.();
        if (!update.docChanged) return;
        const dirty = !update.state.doc.eq(draft.saved);
        if (dirty !== draft.dirty) {
          draft.dirty = dirty;
          refresh();
        }
      }),
      fileSyntax.of(grammar),
      markers,
      EditorState.readOnly.of(!writable),
      EditorView.editable.of(writable),
      EditorView.contentAttributes.of({ tabindex: "0" }),
      EditorState.tabSize.of(4),
      indentUnit.of(indent),
      indentOnInput(),
      closeBrackets(),
      autocompletion(),
      EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
      drawSelection(),
      rectangularSelection(),
      highlightSpecialChars(),
      highlightSelectionMatches(),
      search({ top: true }),
      EditorState.phrases.of(
        zh
          ? {
              Find: "查找",
              Replace: "替换",
              next: "下一个",
              previous: "上一个",
              all: "全部",
              "match case": "区分大小写",
              regexp: "正则表达式",
              "by word": "全字匹配",
              replace: "替换",
              "replace all": "全部替换",
              close: "关闭",
              "Go to line": "转到行",
              go: "转到",
            }
          : {},
      ),
      syntax,
      bracketMatching(),
      history(),
      lineNumbers(),
      foldGutter(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      keymap.of([
        { key: "Mod-g", run: gotoLine },
        { key: "Tab", run: acceptCompletion },
        ...closeBracketsKeymap,
        {
          key: "Mod-s",
          run: () => {
            save();
            return true;
          },
        },
        indentWithTab,
        ...searchKeymap,
        ...foldKeymap,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
    ],
  });
  const draft: Draft = {
    path,
    language: language(path),
    original,
    state,
    saved: state.doc,
    busy: false,
    dirty: false,
    error: "",
    save,
    scroll: 0,
    left: 0,
    indent,
  };
  return draft;
}

export function Editor({ draft, changedPath }: { draft: Draft; changedPath?: string }) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [blocks, setBlocks] = useState<ReturnType<typeof changeBlocks>>([]);
  const path = draft.path;
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: draft.state });
    editor.current = view;
    view.scrollDOM.scrollTop = draft.scroll;
    view.scrollDOM.scrollLeft = draft.left;
    view.focus();
    return () => {
      draft.scroll = view.scrollDOM.scrollTop;
      draft.left = view.scrollDOM.scrollLeft;
      view.destroy();
      editor.current = null;
    };
  }, [draft]);
  useEffect(() => {
    const next = language(path);
    if (draft.language === next) return;
    let live = true;
    void parser(path)
      .catch(() => [])
      .then((grammar) => {
        if (!live || draft.path !== path || !editor.current) return;
        draft.language = next;
        editor.current.dispatch({ effects: fileSyntax.reconfigure(grammar) });
      });
    return () => {
      live = false;
    };
  }, [draft, path]);
  useEffect(() => {
    let live = true;
    async function highlight() {
      const reply =
        changedPath && (await useRemoteStore.getState().sendCommand({ type: "git_diff", path: changedPath }));
      if (!live) return;
      const lines = reply && reply.type === "git_diff" ? changedLines(reply.diff) : [];
      editor.current?.dispatch({ effects: setChanges.of(lines) });
      setBlocks(changeBlocks(lines));
    }
    void highlight();
    return () => {
      live = false;
    };
  }, [draft, draft.saved, changedPath]);
  return (
    <div className="ide-editor">
      <div ref={host} className="h-full" />
      <div
        className="ide-overview"
        aria-hidden
        style={{ maxHeight: "calc(" + draft.saved.lines + " * var(--ide-line-height))" }}
      >
        {blocks.map(({ line, kind, count }) => (
          <i
            key={line + kind}
            data-kind={kind}
            style={{
              top: ((line - 1) * 100) / draft.saved.lines + "%",
              height: (count * 100) / draft.saved.lines + "%",
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function CursorPosition({ draft }: { draft: Draft }) {
  const [, refresh] = useReducer((n) => n + 1, 0);
  useLayoutEffect(() => {
    draft.cursor = refresh;
    return () => {
      draft.cursor = undefined;
    };
  }, [draft]);
  const head = draft.state.selection.main.head;
  const line = draft.state.doc.lineAt(head);
  return (
    <span className="shrink-0 tabular-nums">
      {line.number}:{head - line.from + 1}
    </span>
  );
}
