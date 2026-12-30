//! Shares a one-based line and column between the footer, keyboard navigation and the editor.
import { useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import { Prec, type EditorState } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { CornerDownLeft, MapPin } from "lucide-react";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { workspaceShortcut } from "~/lib/platform";
import { useEditorExtension } from "./project/extension";
import type { Draft } from "./Editor";

function position(state: EditorState) {
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  return line.number + ":" + (head - line.from + 1);
}

function destination(state: EditorState, text: string) {
  const match = /^([+-]?)(\d+)(%?)(?::(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const { doc, selection } = state;
  const [, sign, number, percent, column] = match;
  const base = sign ? doc.lineAt(selection.main.head).number : 0;
  const amount = percent ? Math.round((doc.lines * Number(number)) / 100) : Number(number);
  const line = base + (sign === "-" ? -amount : amount);
  const col = Number(column ?? 1);
  if (line < 1 || line > doc.lines || col < 1) return null;
  const row = doc.line(line);
  return Math.min(row.to, row.from + col - 1);
}

export function CursorPosition({ draft, zh }: { draft: Draft; zh: boolean }) {
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [input, setInput] = useState<string | null>(null);
  const [invalid, showError] = useState(false);
  const field = useRef<HTMLInputElement>(null);
  const label = zh ? "转到行和列" : "Go to Line and Column";
  const extension = useMemo(() => {
    function show(view: EditorView) {
      setInput(position(view.state));
      showError(false);
      return true;
    }
    return [
      EditorView.updateListener.of((update) => {
        if (update.docChanged || update.selectionSet) refresh();
      }),
      Prec.high(
        keymap.of([
          { key: "Mod-g", run: show },
          { key: "Mod-Alt-g", run: show },
        ]),
      ),
    ];
  }, []);
  useEditorExtension(draft, extension);
  useLayoutEffect(() => setInput(null), [draft]);
  function jump() {
    const view = draft.view;
    if (!view || input === null) return;
    const anchor = destination(view.state, input);
    if (anchor === null) {
      showError(true);
      field.current?.select();
      return;
    }
    view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: "center" }) });
    setInput(null);
  }
  return (
    <>
      <button
        className="ide-cursor-position"
        aria-label={label}
        title={label + " (" + workspaceShortcut("G") + ")"}
        onClick={() => {
          setInput(position(draft.state));
          showError(false);
        }}
      >
        {position(draft.state)}
      </button>
      {input !== null && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setInput(null);
          }}
        >
          <DialogPopup
            size="sm"
            className="ide-entry"
            aria-label={label}
            initialFocus={field}
            finalFocus={() => draft.view?.contentDOM ?? false}
          >
            <form
              className="ide-entry-name"
              onSubmit={(event) => {
                event.preventDefault();
                jump();
              }}
            >
              <b>{label}</b>
              <div className="ide-name-field">
                <MapPin size={15} />
                <input
                  ref={field}
                  value={input}
                  aria-label={label}
                  aria-invalid={invalid}
                  autoComplete="off"
                  placeholder="23:1"
                  onFocus={(event) => event.target.select()}
                  onChange={(event) => {
                    setInput(event.target.value);
                    showError(false);
                  }}
                />
                <button type="submit" aria-label={zh ? "转到" : "Go"}>
                  <CornerDownLeft size={15} />
                </button>
              </div>
              {invalid && (
                <p role="alert" className="text-destructive">
                  {zh
                    ? "请输入有效的行号或行号和列号，如 23:1"
                    : "Enter a valid line or line and column, e.g. 23:1"}
                </p>
              )}
            </form>
          </DialogPopup>
        </Dialog>
      )}
    </>
  );
}
