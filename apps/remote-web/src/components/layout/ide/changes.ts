//! Maps repository changes to the active workspace and the new side of a unified diff.
export const directory = (value: string) => value.replaceAll("\\", "/").replace(/\/+$/, "") + "/";

export function projectPath(workspace: string, root: string | null | undefined, path: string) {
  return root ? relativePath(workspace, directory(root) + path) : path;
}

export function relativePath(workspace: string, full: string) {
  const base = directory(workspace);
  const prefix = full.slice(0, base.length);
  const matches = /^[a-z]:\//i.test(base) ? prefix.toLowerCase() === base.toLowerCase() : prefix === base;
  return matches ? full.slice(base.length) : null;
}

export type Change = { line: number; kind: "added" | "modified" | "removed" };

export function changeBlocks(changes: Change[]) {
  const blocks: (Change & { count: number })[] = [];
  for (const change of changes) {
    const last = blocks.at(-1);
    if (last && last.kind === change.kind && last.line + last.count === change.line) last.count++;
    else blocks.push({ ...change, count: 1 });
  }
  return blocks;
}

export function changedLines(diff: string) {
  const result: Change[] = [];
  let line = 0;
  let removed = 0;
  function finishGroup() {
    if (removed) result.push({ line, kind: "removed" });
    removed = 0;
  }
  for (const text of diff.split("\n")) {
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)/.exec(text);
    if (hunk) {
      finishGroup();
      line = Math.max(1, Number(hunk[1]));
    } else if (line && text.startsWith("-")) {
      removed++;
    } else if (line && text.startsWith("+")) {
      result.push({ line: line++, kind: removed ? "modified" : "added" });
      if (removed) removed--;
    } else if (line && text.startsWith(" ")) {
      finishGroup();
      line++;
    }
  }
  finishGroup();
  return result;
}
