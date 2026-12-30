//! Owns one local language server per language family and active project.
import { autocompletion } from "@codemirror/autocomplete";
import { LSPClient, hoverTooltips, signatureHelp, serverDiagnostics } from "@codemirror/lsp-client";
import { setDiagnostics } from "@codemirror/lint";
import DOMPurify from "dompurify";
import type { Diagnostic, PublishDiagnosticsParams, WorkspaceEdit } from "vscode-languageserver-protocol";
import type { Draft } from "../Editor";
import { launch, type Process } from "../project/native";
import { fileUri, offset, projectFile } from "../project/positions";
import { TabWorkspace, projectEdits } from "./workspace";
import { LanguageTransport } from "./transport";
import { completionSource } from "./completion";
import { type Tool, type Override } from "./tools";

export type Diagnostics = { version?: number; items: Diagnostic[] };
export const reason = (error: unknown) =>
  typeof error === "object" && error && "message" in error ? String(error.message) : String(error);

export class LanguageService {
  readonly client: LSPClient;
  readonly workspace: TabWorkspace;
  readonly problems = new Map<string, Diagnostics>();
  state: "starting" | "ready" | "failed" = "starting";
  error = "";
  notice = "";
  private readonly job: Process;
  private readonly transport: LanguageTransport;
  private disposed = false;
  private warmup?: Promise<void>;
  private indexed?: () => void;
  private log = "";
  constructor(
    readonly root: string,
    readonly tool: Tool,
    overrides: Override,
    drafts: Map<string, Draft | null>,
    private refresh: () => void,
    apply: (edit: WorkspaceEdit) => Promise<boolean>,
  ) {
    this.job = launch(root, { type: "service", tool, ...overrides }, (event) => {
      if (this.disposed) return;
      if (event.type === "message") {
        try {
          this.transport.incoming(event.data);
        } catch (error) {
          this.fail(reason(error));
        }
      } else if (event.type === "stderr") this.log = (this.log + event.text).slice(-2400);
      else if (event.type === "exit") this.fail(this.log.trim() || event.text || "Exit " + event.code);
    });
    this.transport = new LanguageTransport(root, this.job, this.fail, apply);
    this.client = new LSPClient({
      workspace: (client) => new TabWorkspace(client, root, tool, drafts),
      rootUri: fileUri(root),
      timeout: 25000,
      sanitizeHTML: (html) =>
        DOMPurify.sanitize(html, {
          ALLOWED_TAGS: [
            "b",
            "strong",
            "i",
            "em",
            "p",
            "code",
            "pre",
            "span",
            "br",
            "ul",
            "ol",
            "li",
            "hr",
            "table",
            "thead",
            "tbody",
            "tr",
            "th",
            "td",
          ],
          ALLOWED_ATTR: ["class"],
        }),
      initializationOptions:
        tool === "typescript"
          ? {
              preferences: {
                includeCompletionsForModuleExports: true,
                includeCompletionsForImportStatements: true,
              },
            }
          : undefined,
      notificationHandlers: {
        "textDocument/publishDiagnostics": (_, params: PublishDiagnosticsParams) => this.diagnostics(params),
        "window/showMessage": (_, params: { type: number; message: string }) => {
          if (params.type <= 2 && params.message !== this.notice) {
            this.notice = params.message;
            this.refresh();
          }
          return true;
        },
      },
      extensions: [
        autocompletion({ override: [(context) => source(context)] }),
        hoverTooltips(),
        signatureHelp(),
        serverDiagnostics(),
        {
          clientCapabilities: {
            workspace: {
              configuration: true,
              workspaceFolders: true,
              applyEdit: true,
              workspaceEdit: { documentChanges: true },
            },
            textDocument: {
              documentSymbol: { hierarchicalDocumentSymbolSupport: true },
              codeAction: {
                codeActionLiteralSupport: {
                  codeActionKind: {
                    valueSet: [
                      "",
                      "quickfix",
                      "refactor",
                      "source",
                      "source.organizeImports",
                      "source.fixAll",
                    ],
                  },
                },
                resolveSupport: { properties: ["edit"] },
              },
              completion: {
                completionItem: {
                  resolveSupport: { properties: ["documentation", "detail", "additionalTextEdits"] },
                },
              },
            },
          },
        },
      ],
    });
    this.workspace = this.client.workspace as TabWorkspace;
    const source = completionSource(this.client, this.transport, () => this.warmup);
    void this.start();
  }

  private async start() {
    try {
      await this.job.ready;
      if (this.disposed || this.error) return;
      this.client.connect(this.transport);
      await this.client.initializing;
      if (this.disposed || this.state === "failed") return;
      if (this.tool === "typescript") {
        this.warmup = new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer);
            this.warmup = undefined;
            resolve();
          };
          const timer = setTimeout(done, 2500);
          this.indexed = done;
        });
      }
      this.state = "ready";
      this.sync();
      this.refresh();
    } catch (e) {
      this.fail(reason(e));
    }
  }

  private fail = (message: string) => {
    if (this.disposed || this.state === "failed") return;
    this.error = message;
    this.state = "failed";
    this.problems.clear();
    this.shutdown();
    this.refresh();
  };

  private diagnostics(params: PublishDiagnosticsParams) {
    const path = projectFile(this.root, params.uri);
    if (!path) return true;
    const file = this.workspace.getFile(params.uri);
    if (file && params.version != null && params.version !== file.version) return true;
    if (file) this.indexed?.();
    if (params.diagnostics.length)
      this.problems.set(path, { version: params.version, items: params.diagnostics });
    else this.problems.delete(path);
    this.refresh();
    return false;
  }

  restore(draft: Draft) {
    const data = this.problems.get(draft.path);
    if (!draft.view) return;
    const doc = draft.state.doc;
    const file = this.workspace.getFile(fileUri(this.root, draft.path));
    const items = data?.version == null || file?.version === data.version ? data?.items : [];
    draft.view.dispatch(
      setDiagnostics(
        draft.state,
        (items ?? []).map((d) => ({
          from: offset(doc, d.range.start),
          to: offset(doc, d.range.end),
          message: d.message,
          severity:
            d.severity === 1 ? "error" : d.severity === 2 ? "warning" : d.severity === 3 ? "info" : "hint",
        })),
      ),
    );
  }

  sync() {
    if (this.state !== "ready" || this.disposed) return;
    this.workspace.reconcile();
    this.client.sync();
  }
  saved(draft: Draft) {
    if (this.state !== "ready" || this.disposed) return;
    this.sync();
    const sync = this.client.serverCapabilities?.textDocumentSync;
    const save = typeof sync === "object" && sync.save;
    if (save)
      this.client.notification("textDocument/didSave", {
        textDocument: { uri: fileUri(this.root, draft.path) },
        text: typeof save === "object" && save.includeText ? draft.saved.toString() : undefined,
      });
  }
  async request<Result>(method: string, params: unknown) {
    if (this.disposed || this.state !== "ready") throw new Error(this.error || "LSP");
    this.sync();
    return this.client.request<unknown, Result>(method, params);
  }
  edits(edit: WorkspaceEdit) {
    this.sync();
    return projectEdits(this.root, edit, (uri) => this.workspace.getFile(uri)?.version);
  }
  private shutdown() {
    this.indexed?.();
    this.transport.close(this.error || "Workspace closed");
    this.client.disconnect();
    this.job.dispose();
  }
  dispose() {
    this.disposed = true;
    this.shutdown();
  }
}
