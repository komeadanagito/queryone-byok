//! Keeps inline AI context small and removes duplicated source boundaries without stripping indentation.
import type { Text } from "@codemirror/state";

export function codeWindow(doc: Text, position: number) {
  return {
    before: doc.sliceString(Math.max(position - 6000, 0), position).replace(/^[\udc00-\udfff]/, ""),
    after: doc.sliceString(position, position + 2000).replace(/[\ud800-\udbff]$/, ""),
  };
}

export function insertion(response: string, before: string, after: string) {
  const text = response.replace(/\r\n?/g, "\n");
  const fence = text.match(/^\s*\x60{3}[^\n]*\n([\s\S]*?)\n\x60{3}\s*$/);
  let result = fence?.[1] ?? text;
  const prefix = before.split("\n").at(-1) ?? "";
  const suffix = after.split("\n", 1)[0];
  if (prefix.trim().length >= 3 && result.startsWith(prefix)) result = result.slice(prefix.length);
  if (after && result.endsWith(after)) result = result.slice(0, -after.length);
  else if (suffix.trim() && result.endsWith(suffix)) result = result.slice(0, -suffix.length);
  return result.trim() ? result : "";
}
