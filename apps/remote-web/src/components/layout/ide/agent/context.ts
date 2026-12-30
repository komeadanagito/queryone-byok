//! Bounds editor, diagnostic and process excerpts to the user's chosen repair target.
import type { Draft } from "../Editor";
import type { Issue } from "../language/Problems";

function bounded(text: string, limit: number) {
  if (text.length <= limit) return text;
  return text.slice(0, limit / 2) + "\n…\n" + text.slice(-limit / 2);
}

export function issueContext({ path, diagnostic }: Issue) {
  const { line, character } = diagnostic.range.start;
  const label = [diagnostic.source, diagnostic.code].filter((v) => v != null).join(" ");
  return (
    path + ":" + (line + 1) + ":" + (character + 1) + " " + label + " " + bounded(diagnostic.message, 1400)
  );
}

export function sourceContext(draft: Pick<Draft, "path" | "dirty" | "state">, issues: Issue[], zh: boolean) {
  const { doc, selection } = draft.state;
  const { from, to, empty } = selection.main;
  const start = doc.lineAt(from);
  const end = doc.lineAt(Math.max(from, to - 1));
  const first = empty ? Math.max(start.number - 12, 1) : start.number;
  const last = empty ? Math.min(end.number + 12, doc.lines) : end.number;
  const excerpt = empty
    ? doc.sliceString(Math.max(doc.line(first).from, from - 4200), Math.min(doc.line(last).to, to + 4200))
    : bounded(doc.sliceString(from, to), 8400);
  const position = draft.path + ":" + start.number + ":" + (from - start.from + 1);
  const label = draft.dirty ? (zh ? "（未保存）" : " (unsaved)") : "";
  const relevant = issues.filter(
    ({ path, diagnostic: { range } }) =>
      path === draft.path && range.start.line < last && range.end.line >= first - 1,
  );
  return [position + label, excerpt, ...relevant.slice(0, 3).map(issueContext)].join("\n");
}

export function failureContext(log: string, exit: number | null, error: string, zh: boolean) {
  const header = exit == null ? "" : (zh ? "退出码 " : "Exit code ") + exit + "\n";
  const output = [log, error]
    .filter(Boolean)
    .join("\n")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "");
  return header + bounded(output.trim(), 12000);
}
