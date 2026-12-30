//! Translates project-relative paths and UTF-16 editor offsets to language protocol coordinates.
import type { Text } from "@codemirror/state";
import type { Position, Range } from "vscode-languageserver-protocol";
import { URI } from "vscode-uri";
import { relativePath } from "../changes";

export type Location = { path: string; range?: Range };

export function fileUri(root: string, path = "") {
  const base = root.replaceAll("\\", "/").replace(/\/+$/, "");
  return URI.file((path ? base + "/" + path : base) || "/").toString();
}

export function projectFile(root: string, url: string) {
  try {
    const uri = URI.parse(url, true);
    if (uri.scheme !== "file" || uri.query || uri.fragment) return null;
    const drive = uri.path.replace(/^\/([a-z]:\/)/i, "$1");
    const full = uri.authority ? "//" + uri.authority + drive : drive;
    const relative = relativePath(root, full);
    return relative && !relative.split("/").some((p) => !p || p === "." || p === ".." || /[\\:\0]/.test(p))
      ? relative
      : null;
  } catch {
    return null;
  }
}

export function point(doc: Text, pos: number): Position {
  const line = doc.lineAt(pos);
  return { line: line.number - 1, character: pos - line.from };
}

export function offset(doc: Text, pos: Position) {
  const line = doc.line(Math.min(doc.lines, Math.max(pos.line + 1, 1)));
  return line.from + Math.max(0, Math.min(pos.character, line.length));
}

export function rangeAt(line: number, start: number, end = start): Range {
  return { start: { line, character: start }, end: { line, character: end } };
}
