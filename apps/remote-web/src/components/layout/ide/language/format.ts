//! Formats the current revision and drops results overtaken by newer editor input.
import { isolateHistory } from "@codemirror/commands";
import type { TextEdit } from "vscode-languageserver-protocol";
import type { Draft } from "../Editor";
import { changeDraft, prepareEdits, textChanges } from "../project/edits";
import { invokeIde } from "../project/native";
import { fileUri } from "../project/positions";
import type { LanguageService } from "./client";

export const canFormat = (path: string) =>
  /\.(py[wi]?|jsonc?|ya?ml|md|markdown|s?css|html|[cm]?[jt]sx?|vue|go|rs|c|cc|cxx|cpp|hpp|h)$/i.test(path);

export async function formatSource(
  root: string,
  draft: Draft,
  service: LanguageService | undefined,
  zh: boolean,
) {
  const path = draft.path;
  const before = draft.state.doc;
  if (draft.state.readOnly || draft.conflict !== undefined) throw new Error(path);
  const check = () => {
    if (draft.path !== path || draft.state.doc !== before || draft.conflict !== undefined)
      throw new Error(zh ? "格式化期间文件有新修改，请重试" : "File changed during formatting. Try again.");
  };
  const annotations = isolateHistory.of("full");
  if (service?.client.serverCapabilities?.documentFormattingProvider) {
    const edits = await service.request<TextEdit[] | null>("textDocument/formatting", {
      textDocument: { uri: fileUri(root, path) },
      options: {
        tabSize: draft.state.tabSize,
        insertSpaces: draft.indent !== "\t",
        trimTrailingWhitespace: true,
      },
    });
    check();
    const [patch] = await prepareEdits(
      (edits ?? []).map((edit) => ({ path, range: edit.range, text: edit.newText })),
      async () => draft,
    );
    check();
    if (patch) changeDraft(draft, { changes: patch.changes, annotations, userEvent: "input.format" });
    return;
  }
  const text = before.toString();
  const result = await invokeIde<string>(root, { type: "format", path, text });
  check();
  const formatted = draft.state.toText(result).toString();
  if (text === formatted) return;
  const changes = textChanges(text, formatted);
  changeDraft(draft, { changes, annotations, userEvent: "input.format" });
}
