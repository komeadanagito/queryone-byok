//! Shows one tool's real command, output, file changes or Agent-supplied status details.
import { ChevronRight, CircleAlert, LoaderCircle } from "lucide-react";
import { useState } from "react";
import type { ToolInfo, TranscriptRow } from "~/lib/protocol";
import { ChangeCard, ChangeCounts, type OpenChange } from "./ChangeCard";
import { toolKind, ToolIcon, type WorkCopy, type ToolKind } from "./ToolIcon";

export function StepStatus({ failed, running, copy }: { failed: boolean; running: boolean; copy: WorkCopy }) {
  return <>
    {failed && <CircleAlert role="img" aria-label={copy.failed} size={14} className="shrink-0 text-destructive" />}
    {running && <LoaderCircle role="img" aria-label={copy.running} size={14} className="shrink-0 motion-safe:animate-spin" />}
  </>;
}

export function ShellCommandBlock({ command, output }: { command?: string; output?: string }) {
  return (
    <div className="work-output select-text">
      {command && <pre className="work-command"><span aria-hidden className="select-none">$ </span>{command}</pre>}
      {output && <pre>{output}</pre>}
    </div>
  );
}

export function actionLabel(tool: ToolInfo, kind: ToolKind) {
  if (kind === "mcp") {
    const title = tool.title?.replace(/^mcp__([^_].*?)__/, "$1 · ");
    return [tool.detail, title].filter(Boolean).join(" · ");
  }
  if (kind === "edit" && tool.changes?.length) return tool.changes[0].path.split(/[\\/]/).pop();
  if ((kind === "read" || kind === "image") && tool.path) return tool.path.split(/[\\/]/).pop();
  if (kind === "terminal" && tool.command) return commandTitle(tool);
  return tool.detail || tool.command || tool.path;
}

function commandTitle(tool: ToolInfo) {
  const description = tool.title && !/^(run|bash|shell|execute|terminal)$/i.test(tool.title) ? tool.title : "";
  const title = description || tool.command || tool.detail;
  // The wrapper stays available verbatim in the expanded command.
  const inner = title?.match(/^"?(?:[^"\r\n]*[\\/])?(?:powershell|pwsh|cmd)(?:\.exe)?"?\s+(?:-Command|\/c)\s+([\s\S]+)/i);
  const command = inner ? inner[1].replace(/^(["'])([\s\S]*)\1$/, "$2") : title;
  return command?.replace(/^\[Console\]::OutputEncoding\s*=\s*\[System\.Text\.Encoding\]::UTF8\s*(?:;|\r?\n)\s*(?=\S)/i, "");
}

type StepProps = { row: TranscriptRow; copy: WorkCopy; onPreviewFile: OpenChange };

export function WorkStep({ row, copy, onPreviewFile }: StepProps) {
  const [open, setOpen] = useState(false);
  const kind = toolKind(row);
  const tool = row.tool ?? {};
  const output = tool.output || row.text;
  const running = row.status === "loading";
  const failed = row.status === "error";
  const status = <StepStatus failed={failed} running={running} copy={copy} />;

  if (kind === "edit" && !failed && (tool.changes?.length || tool.path)) {
    const changes = tool.changes?.length ? tool.changes : [{ path: tool.path!, diff: "" }];
    return (
      <>
        {changes.map((change, i) => (
          <ChangeCard key={change.path + i} change={change} onPreviewFile={onPreviewFile}
            added={changes.length === 1 ? tool.added : undefined} removed={changes.length === 1 ? tool.removed : undefined} />
        ))}
        {!!tool.omitted && <span className="work-truncated">{copy.moreChanges(tool.omitted)}</span>}
        {output && <details className="work-detail"><summary>{copy.tools.edit}</summary>
          <ShellCommandBlock output={output} /></details>}
      </>
    );
  }

  if (kind === "terminal") {
    const title = commandTitle(tool) || copy.tools.terminal;
    const canOpen = !!(tool.command || output);
    const inline = tool.command === title;
    const tail = output?.trimEnd().split("\n").slice(-4).join("\n");
    return (
      <div className="work-card" data-failed={failed}>
        <button type="button" className="work-heading" disabled={!canOpen} title={title}
          aria-expanded={canOpen ? open : undefined} onClick={() => setOpen(!open)}>
          <ToolIcon kind={kind} copy={copy} />
          <span className={open && inline ? "work-command-title select-text" : "truncate"}>{title}</span>
          {status}
          {canOpen && <ChevronRight size={13} className="work-chevron" />}
        </button>
        {(output || (open && tool.command && !inline)) && (
          <ShellCommandBlock command={open && !inline ? tool.command : undefined} output={open ? output : tail} />
        )}
      </div>
    );
  }

  const info = actionLabel(tool, kind);
  const label = kind === "thinking"
    ? row.wait || (running ? copy.thinking : row.seconds ? copy.thought(row.seconds) : copy.thoughtBriefly)
    : kind === "mcp" ? info || "MCP"
    : kind === "read" || kind === "list" || kind === "search" || kind === "plan" || kind === "agent" ||
      kind === "image" || kind === "diagnostics" || kind === "question" || kind === "remove"
      ? copy.tools[kind] : tool.title || copy.tools[kind];
  const detail = info && info !== label ? info : null;
  const hasBody = !!(tool.command || output);
  const heading = <>
    <ToolIcon kind={kind} copy={copy} />
    <span className="work-title" title={label}>{label}</span>
    {!tool.path && detail && <span className="work-extra">{detail}</span>}
    {status}
    {hasBody && <ChevronRight size={13} className="work-chevron" />}
  </>;
  return (
    <div className="work-step" data-failed={failed}>
      <div className="work-row">
        {hasBody ? (
          <button type="button" className="work-line" aria-expanded={open} onClick={() => setOpen(!open)}>
            {heading}
          </button>
        ) : <span className="work-line">{heading}</span>}
        {tool.path && <button type="button" className="work-path" title={tool.path}
          onClick={() => onPreviewFile(tool.path!)}>{tool.path.split(/[\\/]/).pop()}</button>}
        <ChangeCounts added={tool.added} removed={tool.removed} />
      </div>
      {open && (kind === "thinking"
        ? <div className="work-thought select-text">{output}</div>
        : <ShellCommandBlock command={tool.command} output={output} />)}
    </div>
  );
}
