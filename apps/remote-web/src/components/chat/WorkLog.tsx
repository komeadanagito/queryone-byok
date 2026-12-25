//! T3 Code WorkLog & ShellCommandBlock components for thinking, tool calls, and folded steps.
import {
  ChevronRightIcon,
  EyeIcon,
} from "lucide-react";
import { memo, useState } from "react";

import { getCopy } from "~/lib/i18n";
import type { TranscriptRow } from "~/lib/protocol";
import { cn } from "~/lib/utils";
import { useRemoteStore } from "~/transport/store";

export function ShellCommandBlock({
  command,
  output,
}: {
  command?: string;
  output?: string;
}) {
  return (
    <div className="mt-1.5 min-w-0 text-xs select-text">
      {command ? (
        <div className="flex items-baseline gap-2 py-1 font-mono text-foreground/90">
          <span aria-hidden="true" className="text-muted-foreground select-none">
            $
          </span>
          <span className="min-w-0 flex-1 break-all whitespace-pre-wrap">{command}</span>
        </div>
      ) : null}
      {output ? (
        <pre className="max-h-72 overflow-auto py-1 font-mono text-[11.5px] leading-relaxed text-foreground/85 whitespace-pre-wrap break-words first:border-t-0">
          {output}
        </pre>
      ) : null}
    </div>
  );
}

function WorkLogStepRow({
  row,
  onPreviewFile,
}: {
  row: TranscriptRow;
  onPreviewFile: (path: string) => void;
}) {
  const locale = useRemoteStore((s) => s.locale);
  const copy = getCopy(locale);
  const [expanded, setExpanded] = useState(false);

  const isRunning = row.status === "loading";
  const isError = row.status === "error";
  const tool = row.tool;

  const title =
    row.kind === "thinking"
      ? row.wait ||
        (isRunning || row.seconds === undefined
          ? copy.timeline.thinking
          : copy.timeline.thought(row.seconds))
      : tool?.title || row.kind;

  const detail = tool?.command ?? tool?.detail;
  const output = tool?.output ?? row.text;
  const command = tool?.command;
  const hasBody = Boolean(command || output);

  return (
    <div className="py-0.5">
      <div
        aria-expanded={hasBody ? expanded : undefined}
        role={hasBody ? "button" : undefined}
        tabIndex={hasBody ? 0 : undefined}
        onClick={hasBody ? () => setExpanded((v) => !v) : undefined}
        onKeyDown={
          hasBody
            ? (e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setExpanded((v) => !v);
                }
              }
            : undefined
        }
        className={cn(
          "group/step font-mono flex min-h-6 items-center gap-2 rounded-lg px-1.5 py-0.5 text-[13px] leading-relaxed transition-colors select-none",
          hasBody && "cursor-pointer hover:bg-accent/65",
        )}
      >
        {hasBody ? (
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 text-icon-muted transition-transform duration-150",
              expanded && "rotate-90",
            )}
          />
        ) : null}


        <div className="flex min-w-0 flex-1 items-baseline gap-1.5 truncate">
          <span
            className={cn(
              "max-w-[65%] truncate font-medium",
              isError
                ? "text-destructive"
                : isRunning
                  ? "live-tool-shine"
                  : "text-secondary-label",
            )}
          >
            {title}
          </span>
          {detail ? (
            <span className="min-w-0 truncate font-mono text-[12px] text-muted-foreground/85">
              {detail}
            </span>
          ) : null}
        </div>

        {/* +added / -removed diff stat pills */}
        {tool?.added || tool?.removed ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums">
            {tool.added ? (
              <span className="text-diff-addition-foreground">+{tool.added}</span>
            ) : null}
            {tool.removed ? (
              <span className="text-diff-deletion-foreground">-{tool.removed}</span>
            ) : null}
          </span>
        ) : null}

        {tool?.path ? (
          <button
            type="button"
            title={copy.timeline.previewFile}
            onClick={(e) => {
              e.stopPropagation();
              onPreviewFile(tool.path!);
            }}
            className="inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover/step:opacity-100"
          >
            <EyeIcon className="size-3" />
            <span className="hidden sm:inline">{copy.timeline.previewFile}</span>
          </button>
        ) : null}

      </div>

      {expanded && hasBody ? (
        <div className="pl-6 pr-1 pb-1">
          {row.kind === "thinking" && output ? (
            <div className="mt-1 max-h-64 overflow-auto rounded-[12px] border border-border/70 bg-muted/50 px-3 py-2 text-xs leading-relaxed text-muted-foreground whitespace-pre-wrap select-text">
              {output}
            </div>
          ) : (
            <ShellCommandBlock command={command} output={output} />
          )}
        </div>
      ) : null}
    </div>
  );
}

export const WorkLogGroup = memo(function WorkLogGroup({
  rows,
  onPreviewFile,
}: {
  rows: TranscriptRow[];
  onPreviewFile: (path: string) => void;
}) {
  const locale = useRemoteStore((s) => s.locale);
  const copy = getCopy(locale);
  const latest = rows.slice().reverse().find(r=>r.tool)?.tool;
  const preview = latest?.command ?? latest?.detail ?? latest?.title;
  const [open, setOpen] = useState(false);

  return (
    <div className="py-1">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1 font-mono text-xs text-muted-foreground hover:text-foreground select-none"
      >
        <ChevronRightIcon className={cn("size-3 shrink-0",open && "rotate-90")}/>
        <span className="shrink-0 tabular-nums">{copy.timeline.stepsSummary(rows.length)}</span>
        {preview && <span className="truncate">· {preview}</span>}
      </button>
      {open ? (
        <div className="mt-0.5 ml-3">
          {rows.map((row) => (
            <WorkLogStepRow key={row.key} row={row} onPreviewFile={onPreviewFile} />
          ))}
        </div>
      ) : null}
    </div>
  );
});
