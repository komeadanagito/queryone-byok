//! Lists diagnostics from all project language services with source navigation.
import { AlertTriangle, CircleX, Info, Check, ChevronUp, ChevronDown } from "lucide-react";
import { forEachDiagnostic, nextDiagnostic, previousDiagnostic } from "@codemirror/lint";
import type { Diagnostic } from "vscode-languageserver-protocol";
import { ToolDialog } from "../project/ToolDialog";
import { offset, point, type Location } from "../project/positions";
import type { Draft } from "../Editor";
import type { LanguageService } from "./client";
import { Repair } from "../agent/AgentActions";
import { issueContext } from "../agent/context";

export type Issue = { path: string; diagnostic: Diagnostic };
export function collectIssues(pool: Iterable<LanguageService>, drafts: Iterable<Draft | null>) {
  const issues: Issue[] = [];
  for (const service of pool) {
    for (const [path, data] of service.problems) {
      for (const diagnostic of data.items) issues.push({ path, diagnostic });
    }
  }
  for (const draft of drafts) {
    if (!draft?.checked) continue;
    const { state, path } = draft;
    forEachDiagnostic(state, (item, from, to) => {
      issues.push({
        path,
        diagnostic: {
          severity: item.severity === "error" ? 1 : 2,
          message: item.message,
          source: item.source ?? draft.language,
          range: { start: point(state.doc, from), end: point(state.doc, to) },
        },
      });
    });
  }
  return issues.sort((a, b) => (a.diagnostic.severity ?? 1) - (b.diagnostic.severity ?? 1));
}

export function Inspections({
  draft,
  issues,
  show,
  zh,
}: {
  draft: Draft;
  issues: Issue[];
  show: () => void;
  zh: boolean;
}) {
  const problems = issues.filter((issue) => issue.path === draft.path);
  const errors = problems.filter((issue) => issue.diagnostic.severity === 1).length;
  const title = problems.length
    ? zh
      ? "查看文件问题"
      : "Show file problems"
    : zh
      ? "没有发现问题"
      : "No problems reported";
  function jump(next: boolean) {
    if (!draft.view) return;
    draft.view.focus();
    (next ? nextDiagnostic : previousDiagnostic)(draft.view);
  }
  const lines = draft.state.doc.lines;
  const marks = new Map<number, Diagnostic>();
  for (const { diagnostic } of problems) {
    const line = diagnostic.range.start.line;
    // Keep the strongest diagnostic visible where many messages share a scrollbar pixel.
    const position = Math.floor((line * 1000) / lines);
    if (line < lines && !marks.has(position)) marks.set(position, diagnostic);
  }
  return (
    <>
      <div className="ide-inspections">
        <button type="button" title={title} aria-label={title} onClick={show}>
          {problems.length === 0 ? (
            <Check size={13} strokeWidth={3} />
          ) : (
            <>
              {errors > 0 && (
                <span data-severity="error">
                  <CircleX size={12} />
                  {errors}
                </span>
              )}
              {problems.length > errors && (
                <span data-severity="warning">
                  <AlertTriangle size={12} />
                  {problems.length - errors}
                </span>
              )}
            </>
          )}
        </button>
        {problems.length > 0 && (
          <>
            <button aria-label={zh ? "上一个问题" : "Previous problem"} onClick={() => jump(false)}>
              <ChevronUp size={14} />
            </button>
            <button aria-label={zh ? "下一个问题" : "Next problem"} onClick={() => jump(true)}>
              <ChevronDown size={14} />
            </button>
          </>
        )}
      </div>
      <div className="ide-issue-track" style={{ maxHeight: "calc(" + lines + " * var(--ide-line-height))" }}>
        {[...marks.values()].map(({ range, severity, message, source }) => {
          const line = range.start.line;
          const label =
            (zh ? "第 " + (line + 1) + " 行" : "Line " + (line + 1)) +
            " · " +
            (source ? source + ": " : "") +
            message;
          return (
            <button
              key={line}
              type="button"
              tabIndex={-1}
              aria-label={label}
              title={label}
              data-severity={severity ?? 1}
              style={{ top: "clamp(0px, " + ((line + 0.5) * 100) / lines + "% - 4px, 100% - 8px)" }}
              onClick={() => {
                const view = draft.view;
                if (!view) return;
                view.dispatch({
                  selection: { anchor: offset(view.state.doc, range.start) },
                  scrollIntoView: true,
                });
                view.focus();
              }}
            />
          );
        })}
      </div>
    </>
  );
}
export function Problems({
  root,
  issues,
  zh,
  go,
  close,
}: {
  root: string;
  issues: Issue[];
  zh: boolean;
  go: (location: Location) => void;
  close: () => void;
}) {
  return (
    <ToolDialog title={zh ? "问题" : "Problems"} close={close} zh={zh}>
      <div className="ide-issues overflow-auto p-1.5">
        {issues.map(({ path, diagnostic: { severity, range, message, source, code } }, i) => {
          const Icon = severity === 1 ? CircleX : severity === 2 ? AlertTriangle : Info;
          return (
            <div key={i} className="flex items-start gap-1">
              <button
                className="flex-1"
                onClick={() => {
                  close();
                  go({ path, range });
                }}
              >
                <Icon
                  size={15}
                  color={severity === 1 ? "#e15755" : severity === 2 ? "#c7932a" : "#669bea"}
                  className="shrink-0"
                />
                <span className="flex-1">
                  <span className="block whitespace-pre-wrap">{message}</span>
                  <small>
                    {path}:{range.start.line + 1}:{range.start.character + 1} · {source} {code}
                  </small>
                </span>
              </button>
              <Repair root={root} zh={zh} excerpt={() => issueContext(issues[i])} diagnostic close={close} />
            </div>
          );
        })}
        {!issues.length && (
          <p className="p-4 text-center text-muted-foreground">
            {zh ? "没有发现问题" : "No problems reported"}
          </p>
        )}
      </div>
    </ToolDialog>
  );
}
