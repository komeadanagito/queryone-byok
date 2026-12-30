//! Keeps every loaded tab visible to its language server, including hidden unsaved buffers.
import { Workspace, LSPPlugin, type LSPClient, type WorkspaceFile } from "@codemirror/lsp-client";
import { ChangeSet } from "@codemirror/state";
import type { TextEdit, WorkspaceEdit } from "vscode-languageserver-protocol";
import type { Draft } from "../Editor";
import { fileUri, projectFile } from "../project/positions";
import type { Edit } from "../project/edits";
import { languageFor, type Tool } from "./tools";

type OpenFile = WorkspaceFile & { draft: Draft; path: string };

export class TabWorkspace extends Workspace {
  files: OpenFile[] = [];
  private version = 0;
  constructor(
    client: LSPClient,
    private root: string,
    private tool: Tool,
    private drafts: Map<string, Draft | null>,
  ) {
    super(client);
  }

  getFile(uri: string) {
    const path = projectFile(this.root, uri);
    return this.files.find((f) => f.path === path) ?? null;
  }

  reconcile() {
    const retained: OpenFile[] = [];
    for (const file of this.files) {
      if (this.drafts.get(file.path) === file.draft) retained.push(file);
      else this.client.didClose(file.uri);
    }
    this.files = retained;
    const paths = new Set(retained.map((f) => f.path));
    for (const [path, draft] of this.drafts) {
      if (!draft || draft.state.readOnly || paths.has(path)) continue;
      const lang = languageFor(path);
      if (lang?.tool !== this.tool) continue;
      const file: OpenFile = {
        draft,
        path,
        uri: fileUri(this.root, path),
        languageId: lang.id,
        doc: draft.state.doc,
        version: ++this.version,
        getView: () => draft.view ?? null,
      };
      this.files.push(file);
      this.client.didOpen(file);
    }
  }
  openFile() {
    this.reconcile();
  }
  closeFile() {
    this.client.sync();
  }

  syncFiles() {
    const updates = [];
    for (const file of this.files) {
      const view = file.getView();
      // Signature help runs during the view update, before the draft listener copies the new state.
      const doc = view?.state.doc ?? file.draft.state.doc;
      const plugin = view && LSPPlugin.get(view);
      const prevDoc = file.doc;
      if (prevDoc === doc) continue;
      const changes =
        plugin?.syncedDoc === prevDoc && !plugin.unsyncedChanges.empty
          ? plugin.unsyncedChanges
          : ChangeSet.of({ from: 0, to: prevDoc.length, insert: doc }, prevDoc.length);
      file.doc = doc;
      file.version = ++this.version;
      if (plugin?.client === this.client) plugin.clear();
      updates.push({ file, prevDoc, changes });
    }
    return updates;
  }
}

export function projectEdits(
  root: string,
  change: WorkspaceEdit,
  version: (uri: string) => number | undefined,
) {
  const edits: Edit[] = [];
  function add(uri: string, changes: TextEdit[], wanted?: number | null) {
    const path = projectFile(root, uri);
    if (!path || (wanted != null && version(uri) !== wanted)) throw new Error(uri);
    for (const edit of changes) edits.push({ path, range: edit.range, text: edit.newText });
  }
  if (change.documentChanges) {
    for (const item of change.documentChanges) {
      if (!("textDocument" in item)) throw new Error(item.kind);
      add(item.textDocument.uri, item.edits, item.textDocument.version);
    }
  } else {
    for (const [uri, changes] of Object.entries(change.changes ?? {})) add(uri, changes);
  }
  return edits;
}
