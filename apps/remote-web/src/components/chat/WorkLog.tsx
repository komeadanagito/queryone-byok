//! Keeps completed work compact while retaining recognizable tool marks and per-step details.
import { ChevronRight } from "lucide-react";
import { memo, useState } from "react";
import { getCopy } from "~/lib/i18n";
import type { TranscriptRow } from "~/lib/protocol";
import { useRemoteStore } from "~/transport/store";
import type { OpenChange } from "./ChangeCard";
import { ToolIcon, toolKind, type ToolKind } from "./ToolIcon";
import { actionLabel, StepStatus, WorkStep } from "./WorkStep";
import "./workLog.css";

type Props = { rows: TranscriptRow[]; onPreviewFile: OpenChange };

function exploration(row: TranscriptRow) {
  if (row.status === "loading" || row.status === "error") return false;
  const kind = toolKind(row);
  return kind === "read" || kind === "search";
}

function ExpandedSteps({ rows, onPreviewFile }: Props) {
  const copy = getCopy(useRemoteStore(s => s.locale)).timeline;
  const step = (row: TranscriptRow) => <WorkStep key={row.key} row={row} copy={copy} onPreviewFile={onPreviewFile} />;
  const items = [];
  for (let i = 0; i < rows.length;) {
    const start = i;
    while (i < rows.length && exploration(rows[i])) i++;
    if (i === start) i++;
    if (i === start + 1) {
      items.push(step(rows[start]));
      continue;
    }
    const run = rows.slice(start, i);
    const reads = run.filter(row => toolKind(row) === "read");
    const files = new Set(reads.map(row => row.tool?.path || row.tool?.detail || row.key));
    items.push(
      <details className="work-exploration" key={rows[start].key}>
        <summary className="work-line">
          <ToolIcon kind={reads.length === run.length ? "read" : "search"} copy={copy} />
          <span>{copy.explored(files.size, run.length - reads.length)}</span>
          <ChevronRight className="work-chevron" size={13} />
        </summary>
        <div>{run.map(step)}</div>
      </details>
    );
  }
  return <div className="work-list">{items}</div>;
}

export const WorkLogGroup = memo(function WorkLogGroup({ rows, onPreviewFile }: Props) {
  const copy = getCopy(useRemoteStore(s => s.locale)).timeline;
  const [open, setOpen] = useState(false);
  const types = new Set<ToolKind>();
  let latest: TranscriptRow | undefined;
  let seconds: number | undefined;
  let failed = false, running = false;
  for (const row of rows) {
    if (row.tool) {
      const kind = toolKind(row);
      types.delete(kind);
      types.add(kind);
      if (row.status === "loading" || latest?.status !== "loading") latest = row;
    }
    failed ||= row.status === "error";
    running ||= row.status === "loading";
    seconds = row.workSeconds ?? seconds;
  }
  if (latest) {
    const kind = toolKind(latest);
    types.delete(kind);
    types.add(kind);
  }
  const marks = [...types].slice(-4);
  if (!marks.length) marks.push("thinking");
  if (types.has("mcp") && !marks.includes("mcp")) marks[0] = "mcp";
  const preview = latest?.tool && actionLabel(latest.tool, toolKind(latest));
  return (
    <div className="work-log">
      <button type="button" className="work-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className={running ? "live-tool-shine" : undefined}>
          {seconds === undefined ? copy.stepsSummary(rows.length) : copy.worked(seconds)}
        </span>
        <ChevronRight size={13} className="work-chevron" />
        <StepStatus failed={failed} running={running} copy={copy} />
        {!open && <>
          <span className="work-marks">{marks.map(kind => <ToolIcon kind={kind} copy={copy} key={kind} />)}</span>
          {preview && <span className="work-extra">{preview}</span>}
        </>}
      </button>
      {open && <ExpandedSteps rows={rows} onPreviewFile={onPreviewFile} />}
    </div>
  );
});
