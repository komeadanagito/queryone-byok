//! Preserves each file's edit history, disk snapshot, cursor and scroll position across tabs.
import { useLayoutEffect, useEffect, useRef, useState, type ReactNode } from "react";
import { Compartment, EditorState, type ChangeDesc, type Text } from "@codemirror/state";
import {
  EditorView,
  drawSelection,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, redo } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput, indentUnit } from "@codemirror/language";
import {
  acceptCompletion,
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completeAnyWord,
} from "@codemirror/autocomplete";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { editorSearch } from "./find";
import { useRemoteStore } from "~/transport/store";
import { isImagePreview } from "~/lib/utils";
import { preview } from "../Files";
import { parser, syntax, syntaxName } from "../ideSyntax";
import { changeBlocks, changedLines } from "./changes";
import { markers, savedDocument, setChanges } from "./lineMarkers";
import { nextDiagnostic, previousDiagnostic, setDiagnosticsEffect } from "@codemirror/lint";
import { configLimit, localChecks } from "./language/config";
import { localTools, readText } from "./project/native";

const tabSize = 4;
const fileSyntax = new Compartment();

function insertIndent(view: EditorView) {
  const { state } = view;
  if (state.readOnly) return false;
  if (state.selection.ranges.some((range) => !range.empty)) return indentMore(view);
  view.dispatch(state.replaceSelection(state.facet(indentUnit)), {
    scrollIntoView: true,
    userEvent: "input.indent",
  });
  return true;
}

function extensionsFor(path: string, grammar: Awaited<ReturnType<typeof parser>>) {
  return [
    grammar,
    syntaxName(path) === "Cargo.toml"
      ? []
      : EditorState.languageData.of(() => [{ autocomplete: completeAnyWord }]),
  ];
}
export async function loadDraft(
  root: string,
  path: string,
  refresh: () => void,
  zh: boolean,
  writable: boolean,
) {
  if (isImagePreview(path)) return null;
  if (writable && localTools(root)) {
    const text = await readText(root, path);
    return createDraft(root, path, text, refresh, await parser(path).catch(() => []), zh, true);
  }
  const data = await preview(root, path);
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
  checked?: boolean;
  state: EditorState;
  saved: Text;
  original: string;
  busy: boolean;
  dirty: boolean;
  error: string;
  scroll: number;
  left: number;
  indent: string;
  view?: EditorView;
  review?: Text;
  conflict?: string;
  save: () => Promise<boolean>;
  savedOnDisk?: () => void;
  beforeSave?: () => Promise<void>;
  remember?: () => void;
  mapLines?: (before: Text, changes: ChangeDesc) => void;
};

export function createDraft(
  root: string,
  path: string,
  original: string,
  refresh: () => void,
  grammar: Awaited<ReturnType<typeof parser>>,
  zh: boolean,
  writable: boolean,
): Draft {
  async function save() {
    if (draft.busy || draft.conflict !== undefined) return false;
    if (!draft.dirty) return true;
    if (!window.frameElement || draft.state.readOnly) return false;
    draft.busy = true;
    refresh();
    if (draft.beforeSave) {
      try {
        await draft.beforeSave();
      } catch (error) {
        draft.busy = false;
        draft.error = String(error);
        refresh();
        return false;
      }
    }
    const snapshot = draft.state.doc;
    const text = snapshot.toString().replaceAll("\n", draft.original.includes("\r\n") ? "\r\n" : "\n");
    return new Promise<boolean>((done) =>
      window.frameElement!.dispatchEvent(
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
                  draft.savedOnDisk?.();
                  const store = useRemoteStore.getState();
                  if (store.place?.workspace === root) void store.refreshGit();
                }
                refresh();
                done(ok && !draft.dirty);
              },
            },
          },
        }),
      ),
    );
  }
  // A continuation line can start at any column. Only infer tabs, never the space width.
  const useTabs =
    /(?:^|[\\/])(?:GNU)?Makefile$|\.mk$/i.test(path) || /^[ \t]+\S/m.exec(original)?.[0].startsWith("\t");
  const indent = useTabs ? "\t" : " ".repeat(tabSize);
  const state = EditorState.create({
    doc: original,
    extensions: [
      EditorView.updateListener.of((update) => {
        draft.state = update.state;
        if (update.selectionSet || update.docChanged) {
          draft.remember?.();
        }
        if (
          update.state.facet(localChecks) &&
          update.transactions.some((tr) => tr.effects.some((effect) => effect.is(setDiagnosticsEffect)))
        ) {
          draft.checked = draft.state.doc.length <= configLimit;
          refresh();
        }
        if (!update.docChanged) return;
        draft.mapLines?.(update.startState.doc, update.changes);
        const dirty = !update.state.doc.eq(draft.saved);
        if (dirty !== draft.dirty) {
          draft.dirty = dirty;
          refresh();
        }
      }),
      fileSyntax.of(extensionsFor(path, grammar)),
      markers,
      EditorState.readOnly.of(!writable),
      EditorView.editable.of(writable),
      EditorView.contentAttributes.of({ tabindex: "0" }),
      EditorState.tabSize.of(tabSize),
      indentUnit.of(indent),
      indentOnInput(),
      closeBrackets(),
      autocompletion({ interactionDelay: 0 }),
      drawSelection(),
      rectangularSelection(),
      highlightSpecialChars(),
      highlightSelectionMatches(),
      editorSearch(zh),
      EditorState.phrases.of(
        zh
          ? {
              close: "关闭",
              "Accept change": "接受改动",
              "Reject change": "拒绝改动",
            }
          : {},
      ),
      syntax,
      bracketMatching(),
      history({ joinToEvent: (tr, adjacent) => adjacent || tr.isUserEvent("input.type.import") }),
      lineNumbers(),
      foldGutter({
        markerDOM(open) {
          const mark = document.createElement("span");
          mark.toggleAttribute("data-folded", !open);
          mark.title = zh ? (open ? "折叠" : "展开") : open ? "Fold" : "Expand";
          return mark;
        },
      }),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      keymap.of([
        { key: "F2", run: nextDiagnostic, shift: previousDiagnostic },
        { win: "Ctrl-Shift-z", run: redo, preventDefault: true },
        { key: "Tab", run: acceptCompletion },
        ...closeBracketsKeymap,
        {
          key: "Mod-s",
          run: () => {
            save();
            return true;
          },
        },
        { key: "Tab", run: insertIndent, shift: indentLess },
        ...searchKeymap,
        ...foldKeymap,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
    ],
  });
  const draft: Draft = {
    path,
    language: syntaxName(path),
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

export function Editor({
  draft,
  changedPath,
  inspection,
}: {
  draft: Draft;
  changedPath?: string;
  inspection?: ReactNode;
}) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView | null>(null);
  const [blocks, setBlocks] = useState<ReturnType<typeof changeBlocks>>([]);
  const path = draft.path;
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: draft.state });
    draft.view = view;
    editor.current = view;
    view.scrollDOM.scrollTop = draft.scroll;
    view.scrollDOM.scrollLeft = draft.left;
    view.focus();
    return () => {
      draft.scroll = view.scrollDOM.scrollTop;
      draft.left = view.scrollDOM.scrollLeft;
      draft.view = undefined;
      view.destroy();
      editor.current = null;
    };
  }, [draft]);
  useEffect(() => {
    const next = syntaxName(path);
    if (draft.language === next) return;
    let live = true;
    void parser(path)
      .catch(() => [])
      .then((grammar) => {
        if (!live || draft.path !== path || !editor.current) return;
        draft.language = next;
        draft.checked = false;
        editor.current.dispatch({ effects: fileSyntax.reconfigure(extensionsFor(path, grammar)) });
      });
    return () => {
      live = false;
    };
  }, [draft, path]);
  useLayoutEffect(() => {
    editor.current?.dispatch({ effects: savedDocument.of(draft.saved) });
  }, [draft, draft.saved]);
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
      {inspection}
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
              maxHeight: 5 * count,
            }}
          />
        ))}
      </div>
    </div>
  );
}
