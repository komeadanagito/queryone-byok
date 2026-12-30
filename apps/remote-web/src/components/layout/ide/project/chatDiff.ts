//! Reconstructs a display-only comparison when the editor still matches every recorded hunk.
import { Text } from "@codemirror/state";
import type { FileChange } from "~/lib/protocol";
import { readPatch } from "../../../diff/patch";

export function chatDiffBase(doc: Text, change: FileChange) {
  if (change.fragment || change.truncated) return;
  const { lines, complete } = readPatch(change.diff, change.path);
  if (!complete) return;
  const current = doc.toJSON();
  const before: string[] = [];
  let next = 1;
  let matched = false;
  for (const { sign, text, newLine, gap } of lines) {
    // A deletion with no surviving context cannot be placed safely in a later revision.
    if (gap && before.length && !matched) return;
    if (gap) matched = false;
    if (newLine < next || newLine > current.length + 1) return;
    while (next < newLine) before.push(current[next++ - 1]);
    if (sign !== "-") {
      if (current[next - 1] !== text) return;
      matched = true;
      next++;
    }
    if (sign !== "+") before.push(text);
  }
  if (!matched) return;
  const original = before.concat(current.slice(next - 1));
  return Text.of(original.length ? original : [""]);
}
