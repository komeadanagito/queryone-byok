//! Handles the workspace requests that accompany CodeMirror's language protocol client.
import type { Transport } from "@codemirror/lsp-client";
import type { CompletionItem, WorkspaceEdit } from "vscode-languageserver-protocol";
import type { Process } from "../project/native";
import { fileUri } from "../project/positions";

type Receiver = (message: string) => void;
type ServerRequest = {
  id: number | string;
  method: string;
  params?: {
    items?: { section?: string }[];
    edit?: WorkspaceEdit;
  };
};

export class LanguageTransport implements Transport {
  private receive?: Receiver;
  private readonly folders;
  private requests = new Map<number, string>();
  completions: CompletionItem[] = [];
  constructor(
    root: string,
    private job: Process,
    private fail: (reason: string) => void,
    private apply: (edit: WorkspaceEdit) => Promise<boolean>,
  ) {
    this.folders = [{ uri: fileUri(root), name: root.split(/[\\/]/).pop() || root }];
  }
  subscribe(handler: Receiver) {
    this.receive = handler;
  }
  unsubscribe(handler: Receiver) {
    if (this.receive === handler) this.receive = undefined;
  }
  send(data: string) {
    const message = JSON.parse(data);
    if (message.method === "initialize") {
      message.params.workspaceFolders = this.folders;
      data = JSON.stringify(message);
    }
    if (message.id != null && message.method) this.requests.set(message.id, message.method);
    void this.job.write(data).catch((e) => this.fail(String(e)));
  }
  incoming(data: string) {
    if (!this.receive) return;
    const message = JSON.parse(data);
    if (message.id != null && message.method) {
      void this.reply(message);
      return;
    }
    if (message.id != null) {
      if (this.requests.get(message.id) === "textDocument/completion")
        this.completions = message.result?.items ?? message.result ?? [];
      this.requests.delete(message.id);
    }
    this.receive(data);
  }
  private async reply({ id, method, params }: ServerRequest) {
    let result: unknown = null;
    switch (method) {
      case "workspace/workspaceFolders":
        result = this.folders;
        break;
      case "workspace/configuration":
        result = (params?.items ?? []).map((item) =>
          item.section === "python.analysis" ? { autoImportCompletions: true } : null,
        );
        break;
      case "workspace/applyEdit":
        result = { applied: !!params?.edit && (await this.apply(params.edit).catch(() => false)) };
        break;
      case "window/workDoneProgress/create":
      case "window/showMessageRequest":
      case "client/registerCapability":
      case "client/unregisterCapability":
        break;
      default:
        this.send(
          JSON.stringify({
            jsonrpc: "2.0",
            id,
            error: { code: -32601, message: "Unsupported LSP method " + method },
          }),
        );
        return;
    }
    if (this.receive) this.send(JSON.stringify({ jsonrpc: "2.0", id, result }));
  }
  close(reason: string) {
    for (const id of this.requests.keys()) {
      this.receive?.(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32800, message: reason } }));
    }
    this.requests.clear();
  }
}
