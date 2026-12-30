//! Owns one cancellable ghost-text proposal for the active CodeMirror view.
import { isolateHistory } from "@codemirror/commands";
import { closeCompletion } from "@codemirror/autocomplete";
import { Prec, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, keymap, ViewPlugin, WidgetType, type ViewUpdate } from "@codemirror/view";
import { useRemoteStore } from "~/transport/store";
import { invokeIde } from "../project/native";
import { codeWindow, insertion } from "./suggestion";

class Ghost extends WidgetType {
  constructor(readonly text: string) {
    super();
  }
  get lineBreaks() {
    return this.text.split("\n").length - 1;
  }
  eq(other: Ghost) {
    return this.text === other.text;
  }
  toDOM() {
    const span = document.createElement("span");
    span.className = this.text ? "ide-ghost" : "ide-ghost-loading";
    span.textContent = this.text || " …";
    span.setAttribute("aria-hidden", "true");
    return span;
  }
}

const display = StateEffect.define<string | null>();
const proposal = StateField.define<string | null>({
  create: () => null,
  update(prev, tr) {
    if (tr.docChanged || tr.selection) return null;
    for (const effect of tr.effects) if (effect.is(display)) return effect.value;
    return prev;
  },
});

function chooseModel(model: string, complete: boolean, signal: AbortSignal) {
  return new Promise<string | null>((resolve, reject) => {
    const cancel = () => resolve(null);
    signal.addEventListener("abort", cancel, { once: true });
    const event = new CustomEvent("ide-completion-model", {
      cancelable: true,
      detail: {
        model,
        complete,
        signal,
        resolve: (value: string | null) => {
          signal.removeEventListener("abort", cancel);
          resolve(value);
        },
      },
    });
    if (window.frameElement?.dispatchEvent(event) !== false) reject(new Error("Model picker unavailable"));
  });
}

export function inlineCompletion(root: string, path: string, zh: boolean) {
  const key = "ide.completion:" + root;
  const owner = ViewPlugin.fromClass(
    class {
      controller?: AbortController;
      constructor(readonly view: EditorView) {}
      update(update: ViewUpdate) {
        if (update.docChanged || update.selectionSet) this.destroy();
      }
      destroy() {
        this.controller?.abort();
        this.controller = undefined;
      }
      async start(settings: boolean) {
        const { view } = this;
        const { doc, selection } = view.state;
        if (!settings && (selection.ranges.length !== 1 || !selection.main.empty)) {
          useRemoteStore
            .getState()
            .toast(zh ? "请将光标放在需要补全的位置" : "Place the cursor where you want a completion");
          return;
        }
        this.destroy();
        const controller = (this.controller = new AbortController());
        const { signal } = controller;
        const show = (value: string | null) => view.dispatch({ effects: display.of(value) });
        try {
          closeCompletion(view);
          show(settings ? null : "");
          let model = localStorage.getItem(key);
          if (!model || settings) {
            model = await chooseModel(model ?? "", !settings, signal);
            if (signal.aborted) return;
            if (model) localStorage.setItem(key, model);
            view.focus();
            if (!model || settings) {
              show(null);
              return;
            }
          }
          const code = codeWindow(doc, selection.main.head);
          const response = await invokeIde<string>(root, { type: "complete", model, path, ...code }, signal);
          if (signal.aborted) return;
          const result = insertion(response, code.before, code.after);
          closeCompletion(view);
          show(result || null);
          if (!result) useRemoteStore.getState().toast(zh ? "没有可用的补全建议" : "No suggestion available");
        } catch (error) {
          if (signal.aborted) return;
          show(null);
          useRemoteStore
            .getState()
            .toast(
              (zh
                ? "行内补全失败，请检查补全模型。"
                : "Inline completion failed. Check the completion model. ") + String(error),
              "error",
            );
        } finally {
          if (this.controller === controller) this.controller = undefined;
        }
      }
    },
  );
  const run = (view: EditorView, settings = false) => {
    void view.plugin(owner)?.start(settings);
    return true;
  };
  const extension = [
    proposal,
    owner,
    EditorView.decorations.compute([proposal, "selection"], (state) => {
      const text = state.field(proposal);
      if (text == null) return Decoration.none;
      return Decoration.set([
        Decoration.widget({ widget: new Ghost(text), side: 1 }).range(state.selection.main.head),
      ]);
    }),
    Prec.highest(
      keymap.of([
        { key: "Alt-\\", run: (view) => run(view) },
        {
          key: "Escape",
          run(view) {
            if (view.state.field(proposal) == null) return false;
            view.plugin(owner)?.destroy();
            view.dispatch({ effects: display.of(null) });
            return true;
          },
        },
        {
          key: "Tab",
          run(view) {
            const value = view.state.field(proposal);
            if (!value) return false;
            view.dispatch({
              ...view.state.replaceSelection(value),
              annotations: isolateHistory.of("full"),
              userEvent: "input.complete",
              scrollIntoView: true,
            });
            return true;
          },
        },
      ]),
    ),
  ];
  return { extension, run };
}
