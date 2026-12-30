//! Converts language-server symbols, links and references into selectable project locations.
import type {
  DocumentSymbol,
  Location,
  LocationLink,
  SymbolInformation,
  WorkspaceSymbol,
} from "vscode-languageserver-protocol";
import type { Location as Destination } from "../project/positions";
import { projectFile } from "../project/positions";
import type { LanguageService } from "./client";

export type Target = Destination & { label: string; level?: number; kind?: number; detail?: string };
type Link = Location | LocationLink;
export function targets(root: string, result: Link[] | Link | null) {
  const rows: Target[] = [];
  for (const link of !result ? [] : Array.isArray(result) ? result : [result]) {
    const { uri, range } =
      "targetUri" in link ? { uri: link.targetUri, range: link.targetSelectionRange } : link;
    const path = projectFile(root, uri);
    if (path && range)
      rows.push({
        path,
        range,
        label: path + ":" + (range.start.line + 1) + ":" + (range.start.character + 1),
      });
  }
  return rows;
}

export function outline(path: string, symbols: (DocumentSymbol | SymbolInformation)[], level = 0): Target[] {
  return symbols.flatMap((symbol) => {
    const range = "selectionRange" in symbol ? symbol.selectionRange : symbol.location.range;
    const item: Target = {
      label: symbol.name,
      kind: symbol.kind,
      path,
      range,
      level,
      detail: "detail" in symbol ? symbol.detail : undefined,
    };
    return [
      item,
      ...("children" in symbol && symbol.children ? outline(path, symbol.children, level + 1) : []),
    ];
  });
}

export async function symbols(services: Iterable<LanguageService>, query: string) {
  const rows = await Promise.all(
    [...services].map(async (service) => {
      if (!service.client.serverCapabilities?.workspaceSymbolProvider) return [];
      const result = await service
        .request<WorkspaceSymbol[] | null>("workspace/symbol", { query })
        .catch(() => null);
      const list: Target[] = [];
      for (const symbol of result ?? []) {
        const path = projectFile(service.root, symbol.location.uri);
        if (path && "range" in symbol.location)
          list.push({ path, range: symbol.location.range, label: symbol.name, kind: symbol.kind });
      }
      return list;
    }),
  );
  return rows.flat().slice(0, 120);
}
