//! Resolves language-server documentation and auto-imports only for focused suggestions.
import {
  insertCompletionText,
  pickedCompletion,
  type Completion,
  type CompletionSource,
} from "@codemirror/autocomplete";
import { serverCompletionSource, LSPPlugin, type LSPClient } from "@codemirror/lsp-client";
import type { EditorView } from "@codemirror/view";
import type { CompletionItem } from "vscode-languageserver-protocol";
import { offset } from "../project/positions";
import type { LanguageTransport } from "./transport";

export function completionSource(
  client: LSPClient,
  transport: LanguageTransport,
  indexing: () => Promise<void> | undefined,
): CompletionSource {
  return async (context) => {
    let result = await serverCompletionSource(context);
    const pending = indexing();
    if (pending && result && !result.options.length && !context.aborted) {
      await pending;
      if (context.aborted || context.view?.state.doc !== context.state.doc) return null;
      result = await serverCompletionSource(context);
    }
    if (!result || context.aborted || !client.serverCapabilities?.completionProvider?.resolveProvider)
      return result;
    const source = transport.completions;
    const options = result.options.map((option, index) => {
      const item = source[index];
      if (!item?.data || item.label !== (option.displayLabel ?? option.label)) return option;
      let request: Promise<CompletionItem> | undefined;
      const resolve = () =>
        (request ??= client
          .request<CompletionItem, CompletionItem>("completionItem/resolve", item)
          .catch(() => item));
      const info = async () => {
        const resolved = await resolve();
        const text =
          typeof resolved.documentation === "string" ? resolved.documentation : resolved.documentation?.value;
        if (!text && !resolved.detail) return null;
        const dom = document.createElement("div");
        dom.className = "ide-completion-doc";
        dom.textContent = [resolved.detail, text].filter(Boolean).join("\n\n");
        return dom;
      };
      if (item.additionalTextEdits?.length) return { ...option, info };
      const apply = (view: EditorView, candidate: Completion, from: number, to: number) => {
        const { doc } = view.state;
        const plugin = LSPPlugin.get(view);
        client.sync();
        void client
          .withMapping(async (mapping) => {
            const pending = resolve();
            // Accept the symbol synchronously. The user may already be typing its arguments
            // when an out-of-file suggestion finishes resolving its missing import.
            if (typeof option.apply === "function") option.apply(view, candidate, from, to);
            else
              view.dispatch({
                ...insertCompletionText(view.state, option.apply ?? option.label, from, to),
                annotations: pickedCompletion.of(candidate),
              });
            const accepted = view.state.doc;
            const symbol = accepted.sliceString(from, view.state.selection.main.head);
            const edits = (await pending).additionalTextEdits;
            if (!plugin || !edits?.length || !view.dom.isConnected || LSPPlugin.get(view) !== plugin) return;
            const mappingChanges = mapping.getMapping(plugin.uri);
            if (!mappingChanges) return;
            const start = mappingChanges.mapPos(from);
            if (symbol && view.state.sliceDoc(start, start + symbol.length) !== symbol) return;
            const changes = edits.flatMap((edit) => {
              const a = offset(doc, edit.range.start),
                b = offset(doc, edit.range.end);
              if (mappingChanges.touchesRange(a, b) && (a !== b || a !== from)) return [];
              return [{ from: mappingChanges.mapPos(a), to: mappingChanges.mapPos(b), insert: edit.newText }];
            });
            if (changes.length)
              view.dispatch({
                changes,
                userEvent: view.state.doc === accepted ? "input.type.import" : "input.import",
              });
          })
          .catch((error) => console.warn("Language completion failed", error));
      };
      return { ...option, info, apply };
    });
    return { ...result, options };
  };
}
