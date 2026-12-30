//! Resolves editor commands against the exact buffer revision under the user's cursor.
import type {
  CodeAction,
  Command,
  DocumentSymbol,
  Location,
  LocationLink,
  SymbolInformation,
  WorkspaceEdit,
} from "vscode-languageserver-protocol";
import { type EditorView } from "@codemirror/view";
import type { DocumentsModel } from "../useDocuments";
import type { Preview } from "../project/PreviewEdits";
import { fileUri, point, offset } from "../project/positions";
import { type LanguageService, reason } from "./client";
import { outline, targets } from "./locations";
import type { Prompt } from "./LanguageDialogs";

export type CodeCommand = "definition" | "references" | "structure" | "rename" | "fix";
type Context = {
  zh: boolean;
  docs: DocumentsModel;
  service: LanguageService;
  show: (value: Prompt) => void;
  preview: (value: Preview) => void;
};

export function previewChange(
  ctx: Context,
  edit: WorkspaceEdit,
  title: string,
  after?: (ok: boolean) => void,
) {
  return ctx.docs.prepare(ctx.service.edits(edit)).then((patches) => ctx.preview({ title, patches, after }));
}

export function report(ctx: Context, error: unknown) {
  ctx.show({ type: "message", title: ctx.zh ? "代码工具" : "Code tools", body: reason(error) });
}

export async function runCodeCommand(ctx: Context, cmd: CodeCommand, view: EditorView, at?: number) {
  const { zh, docs, service, show } = ctx;
  const draft = docs.editing;
  if (!draft || draft.view !== view) return;
  const { doc, selection } = view.state;
  const path = draft.path;
  const textDocument = { uri: fileUri(service.root, path) };
  const pos = at ?? selection.main.head;
  const position = point(doc, pos);
  const params = { textDocument, position };
  const lookup = cmd === "definition" || cmd === "references" || cmd === "structure";
  const check = () => {
    if (draft.state.doc !== doc || draft.path !== path || docs.drafts.get(path) !== draft)
      throw new Error(zh ? "代码已更改，请重试" : "Code changed. Please try again.");
    if (lookup && (draft.view !== view || !selection.eq(view.state.selection)))
      throw new Error(zh ? "光标已移动，请重试" : "Cursor moved. Please try again.");
  };
  const send = async <T>(method: string, body: unknown) => {
    // A server can invalidate an otherwise unchanged lookup while it builds its initial index.
    for (let attempt = 0; ; attempt++) {
      check();
      try {
        const result = await service.request<T>(method, body);
        check();
        return result;
      } catch (error) {
        if (!lookup || attempt >= 3 || (error as { code?: number } | null)?.code !== -32801) throw error;
        await new Promise((resolve) => setTimeout(resolve, 120 * 2 ** attempt));
      }
    }
  };
  const failure = (err: unknown) => report(ctx, err);
  switch (cmd) {
    case "definition":
    case "references": {
      const response = await send<Location | Location[] | LocationLink[] | null>(
        "textDocument/" + cmd,
        cmd === "references" ? { ...params, context: { includeDeclaration: true } } : params,
      );
      const rows = targets(service.root, response);
      if (cmd === "definition" && rows.length === 1) docs.go(rows[0]);
      else
        show({
          type: "targets",
          rows,
          title:
            cmd === "references"
              ? zh
                ? "查找引用"
                : "Find references"
              : zh
                ? "转到定义"
                : "Go to definition",
        });
      break;
    }
    case "structure": {
      const result = await send<DocumentSymbol[] | SymbolInformation[] | null>(
        "textDocument/documentSymbol",
        { textDocument },
      );
      show({ type: "targets", rows: outline(path, result ?? []), title: zh ? "文件结构" : "File structure" });
      break;
    }
    case "rename": {
      const range = view.state.wordAt(pos);
      if (!range) throw new Error(zh ? "请将光标放在符号上" : "Move the cursor to a symbol.");
      const word = doc.sliceString(range.from, range.to);
      show({
        type: "rename",
        word,
        submit: (newName) => {
          void send<WorkspaceEdit | null>("textDocument/rename", { ...params, newName })
            .then((change) => {
              if (!change) throw new Error(zh ? "此处不支持重命名" : "Cannot rename here.");
              return previewChange(ctx, change, word + " → " + newName);
            })
            .catch(failure);
        },
      });
      break;
    }
    case "fix": {
      const from = at ?? selection.main.from,
        to = at ?? selection.main.to;
      const diagnostics = (service.problems.get(path)?.items ?? []).filter(
        (d) => offset(doc, d.range.start) <= to && offset(doc, d.range.end) >= from,
      );
      const actions = await send<(CodeAction | Command)[] | null>("textDocument/codeAction", {
        textDocument,
        range: { start: point(doc, from), end: point(doc, to) },
        context: { diagnostics, triggerKind: 1 },
      });
      async function apply(action: CodeAction | Command) {
        check();
        if (typeof action.command === "string") {
          await send("workspace/executeCommand", action);
          return;
        }
        let fix = action as CodeAction;
        if (!fix.edit && !fix.command && fix.data) fix = await send<CodeAction>("codeAction/resolve", fix);
        if (fix.edit) await previewChange(ctx, fix.edit, fix.title);
        else if (fix.command) await send("workspace/executeCommand", fix.command);
        else throw new Error(zh ? "语言服务没有返回可用的修改" : "No edits returned by the language server.");
      }
      show({
        type: "fixes",
        items: (actions ?? [])
          .filter((a) => !("disabled" in a && a.disabled))
          .map((action) => ({
            title: action.title,
            run: () => void apply(action).catch(failure),
          })),
      });
      break;
    }
  }
}
