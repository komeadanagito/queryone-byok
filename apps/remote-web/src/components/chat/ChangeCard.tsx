//! Previews a recorded file change and opens its first affected line on deliberate clicks.
import { ChevronDown, ChevronUp } from "lucide-react";
import { useMemo, useState } from "react";
import type { FileChange } from "~/lib/protocol";
import { getCopy } from "~/lib/i18n";
import { useRemoteStore } from "~/transport/store";
import { code } from "../CodeLine";
import { readPatch } from "../diff/patch";
import { IdeFile } from "../layout/IdeFile";

export type OpenChange = (path: string, line?: number, change?: FileChange) => void;

export function ChangeCounts({ added, removed }: { added?: number; removed?: number }) {
  if (!added && !removed) return null;
  return (
    <span className="change-counts">
      {!!added && <span className="text-diff-addition-foreground">+{added}</span>}
      {!!removed && <span className="text-diff-deletion-foreground">−{removed}</span>}
    </span>
  );
}

export function ChangeCard({ change, added, removed, onPreviewFile }: {
  change: FileChange;
  added?: number;
  removed?: number;
  onPreviewFile: OpenChange;
}) {
  const { path, diff, fragment, truncated } = change;
  const copy = getCopy(useRemoteStore(s => s.locale));
  const [open, setOpen] = useState(false);
  const patch = useMemo(() => readPatch(diff, path, fragment), [diff, path, fragment]);
  const name = path.split(/[\\/]/).pop();
  const changed = patch.lines.findIndex(line => line.sign !== " ");
  const start = Math.max(0, changed - 1);
  const fold = patch.lines.length > 5;
  const lines = fold && !open ? patch.lines.slice(start, start + 5) : patch.lines;
  const label = open ? copy.timeline.collapseDiff : copy.timeline.expandDiff;

  return (
    <div className="work-card change-card" role="group" aria-label={path}>
      <button type="button" className="work-heading" title={path}
        aria-label={copy.timeline.openFile + " " + path}
        onClick={() => onPreviewFile(path, patch.firstLine, change)}>
        <IdeFile path={path} />
        <span className="truncate">{name}</span>
        <ChangeCounts added={added ?? (truncated ? undefined : patch.added)}
          removed={removed ?? (truncated ? undefined : patch.removed)} />
      </button>
      {lines.length > 0 && (
        <div className="change-lines select-text" data-open={open || !fold}>
          <div>
            {lines.map(({ text, sign, number, gap }, i) => (
              <div key={i} data-sign={sign} className={gap && i ? "change-break" : undefined}>
                {number !== undefined && <span className="change-number select-none">{number}</span>}
                <span className="change-sign select-none" aria-hidden="true">{sign === "-" ? "−" : sign}</span>
                <code>{code(text, path)}</code>
              </div>
            ))}
          </div>
        </div>
      )}
      {fold && (
        <button type="button" className="change-fold" title={label} aria-label={label}
          aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? <ChevronUp size={15} /> : <ChevronDown size={15} />}
        </button>
      )}
      {truncated && <p className="work-truncated">{copy.diff.truncated}</p>}
    </div>
  );
}
