//! Reads unified hunks once for line links in chat previews and the full file review.
export interface PatchLine {
  kind: "line";
  file: string;
  text: string;
  number?: number;
  newLine: number;
  sign: " " | "+" | "-";
  gap: number;
}

export function readPatch(diff: string, path = "", fragment = false) {
  const rows: (PatchLine | { kind: "file" | "meta"; text: string })[] = [];
  const lines: PatchLine[] = [];
  let file = path;
  let old = 0, next = 0, oldLeft = 0, newLeft = 0, gap = 0;
  let added = 0, removed = 0, firstLine: number | undefined;
  let valid = true;
  for (const raw of diff.split(/\r?\n/)) {
    if (raw.startsWith("diff --git ")) {
      if (lines.length) valid = false;
      file = path || raw.split(" b/").pop() || "";
      old = next = oldLeft = newLeft = gap = 0;
      if (!path) rows.push({ kind: "file", text: file });
      continue;
    }
    const hunk = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(raw);
    if (hunk) {
      if (oldLeft || newLeft) valid = false;
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
      old = Number(hunk[1]);
      // An empty range names the preceding line, including line zero at the start of a file.
      const start = Number(hunk[3]) + (newLeft ? 0 : 1);
      gap = Math.max(0, start - (next || 1));
      next = start;
      continue;
    }
    if (!raw) continue;
    const sign = raw[0];
    if (!(oldLeft || newLeft) || (sign !== "-" && sign !== "+" && sign !== " ")) {
      if (sign === "+" || sign === "-") valid = valid && !lines.length;
      if (!/^(index |--- |\+\+\+ )/.test(raw)) rows.push({ kind: "meta", text: raw });
      continue;
    }
    const line: PatchLine = {
      kind: "line", file, sign, text: raw.slice(1), gap, newLine: next,
      number: fragment ? undefined : sign === "-" ? old : next,
    };
    if (!fragment && sign !== " ") firstLine ??= next;
    if (sign === "+") added++;
    if (sign === "-") removed++;
    if ((sign !== "+" && !oldLeft) || (sign !== "-" && !newLeft)) valid = false;
    if (sign !== "+") { old++; oldLeft = Math.max(0, oldLeft - 1); }
    if (sign !== "-") { next++; newLeft = Math.max(0, newLeft - 1); }
    lines.push(line);
    rows.push(line);
    gap = 0;
  }
  const complete = valid && !oldLeft && !newLeft && firstLine !== undefined;
  return { rows, lines, added, removed, firstLine, complete };
}
