//! Presents structured replies and copyable code in the conversation column.
import { proseLinks } from "./ProseLinks";
import { CheckIcon, CopyIcon, FileCode2 } from "lucide-react";
import { memo, useState } from "react";

import { code, fenceInfo } from "../CodeLine";
import { IdeFile } from "../layout/IdeFile";
import { getCopy } from "~/lib/i18n";
import type { ProseBlock, ProseRun } from "~/lib/protocol";
import { cn } from "~/lib/utils";
import { useRemoteStore } from "~/transport/store";

function renderRuns(runs: ProseRun[] | undefined) {
  if (!runs?.length) return null;
  return runs.map((run, idx) => {
    if (run.style === "code") {
      return (
        <code
          key={idx}
          className="rounded bg-foreground/[0.055] px-1 py-px font-mono text-[0.86em] text-foreground"
        >
          {proseLinks(run)}
        </code>
      );
    }
    if (run.style === "strong") {
      return (
        <strong key={idx} className="font-semibold text-foreground">
          {proseLinks(run)}
        </strong>
      );
    }
    if (run.style === "em") {
      return (
        <em key={idx} className="italic">
          {proseLinks(run)}
        </em>
      );
    }
    return <span key={idx}>{proseLinks(run)}</span>;
  });
}

const CodeBlock = memo(function CodeBlock({ text, info }: { text: string; info?: string }) {
  const locale = useRemoteStore((s) => s.locale);
  const copy = getCopy(locale);
  const { lang, title } = fenceInfo(info);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures.
    }
  };

  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card">
      <div className="flex items-center gap-1.5 border-b border-border/80 bg-muted/45 px-3 py-1.5 text-xs text-muted-foreground [&>svg]:shrink-0">
        {title ? <IdeFile path={title} /> : <FileCode2 size={14} />}
        {title && <span className="truncate text-foreground" title={title}>{title}</span>}
        <span className="truncate font-mono text-[11px]">{lang || (!title && copy.artifacts.kinds.code)}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="ml-auto inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] hover:bg-accent hover:text-foreground"
        >
          {copied ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
          <span>{copied ? copy.timeline.copied : copy.timeline.copy}</span>
        </button>
      </div>
      <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[12.5px] leading-relaxed text-foreground/92">
        <code>{code(text, lang || title || "")}</code>
      </pre>
    </div>
  );
});

export const AssistantBlocks = memo(function AssistantBlocks({ blocks }: { blocks: ProseBlock[] }) {
  return (
    <div className="text-[14.5px] leading-[1.7] text-foreground/95 select-text [overflow-wrap:anywhere] [&>*+*]:mt-2.5 [&>.reply-item+.reply-item]:mt-1">
      {blocks.map((item, idx) => {
        const kind = item.kind ?? item.type ?? "paragraph";

        if (kind === "code") {
          return <CodeBlock key={idx} text={item.text ?? ""} info={item.info} />;
        }

        if (kind === "heading") {
          return (
            <h3
              key={idx}
              className="pt-1.5 text-[15px] font-semibold text-foreground first:pt-0"
            >
              {renderRuns(item.runs)}
            </h3>
          );
        }

        if (kind === "quote") {
          return (
            <blockquote
              key={idx}
              className="border-l-2 border-border pl-3.5 text-muted-foreground italic"
            >
              {renderRuns(item.runs)}
            </blockquote>
          );
        }

        if (kind === "item") {
          const depth = Math.min(item.depth ?? 0, 3);
          return (
            <div
              key={idx}
              className={cn(
                "reply-item flex items-baseline gap-2 pl-1",
                depth === 1 && "pl-4",
                depth === 2 && "pl-8",
                depth >= 3 && "pl-12",
              )}
            >
              <span
                aria-hidden="true"
                className="shrink-0 text-[0.9em] text-secondary-label select-none"
              >
                {item.marker || "•"}
              </span>
              <div className="min-w-0 flex-1">{renderRuns(item.runs)}</div>
            </div>
          );
        }

        if (kind === "table" && item.rows?.length) {
          const [head, ...body] = item.rows;
          return (
            <div
              key={idx}
              className="my-2 overflow-x-auto rounded-[12px] border border-border bg-card"
            >
              <table className="w-full border-collapse text-left text-[13px] [overflow-wrap:normal]">
                <thead>
                  <tr className="border-b border-border bg-muted/60">
                    {(head ?? []).map((cell, cIdx) => (
                      <th key={cIdx} className="px-3 py-2 font-medium text-foreground">
                        {cell}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {body.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-muted/35">
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          className="px-3 py-2 font-normal text-foreground/88 tabular-nums"
                        >
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        return (
          <p key={idx} className="break-words whitespace-pre-wrap">
            {renderRuns(item.runs)}
          </p>
        );
      })}
    </div>
  );
});
