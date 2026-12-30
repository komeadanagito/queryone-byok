//! Extracts HTML, SVG, Markdown, and code artifacts from the active thread for sandboxed preview and agent feedback.
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  EyeIcon,
  FileCode2Icon,
  FileTextIcon,
  ImageIcon,
  LayoutTemplateIcon,
  SendIcon,
} from "lucide-react";
import { useMemo, useState } from "react";

import { code, fenceInfo } from "~/components/CodeLine";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/primitives";
import { getCopy } from "~/lib/i18n";
import type { TranscriptRow } from "~/lib/protocol";
import { cn } from "~/lib/utils";
import { useRemoteStore } from "~/transport/store";

export type ArtifactKind = "html" | "svg" | "markdown" | "code";

export interface ConversationArtifact {
  id: string;
  kind: ArtifactKind;
  lang: string;
  title: string;
  content: string;
  rowKey: string;
}

const FENCE_RE = /```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g;

function classifyArtifact(lang: string, content: string): ArtifactKind {
  const normalized = lang.trim().toLowerCase();
  const trimmed = content.trim();
  const lower = trimmed.toLowerCase();

  if (
    normalized === "svg" ||
    normalized === "image/svg+xml" ||
    ((normalized === "" || normalized === "xml" || normalized === "html" || normalized === "htm") &&
      lower.startsWith("<svg") &&
      lower.endsWith("</svg>"))
  ) {
    return "svg";
  }
  if (
    normalized === "html" ||
    normalized === "htm" ||
    lower.startsWith("<!doctype html") ||
    lower.startsWith("<html")
  ) {
    return "html";
  }
  if (normalized === "md" || normalized === "markdown") {
    return "markdown";
  }
  return "code";
}

function inferTitle(kind: ArtifactKind, lang: string, content: string, ordinal: number): string {
  if (kind === "html" || kind === "svg") {
    const titleMatch = content.match(/<title[^>]*>([^<]{1,80})<\/title>/i);
    if (titleMatch?.[1]?.trim()) return titleMatch[1].trim();
    if (kind === "html") {
      const headingMatch = content.match(/<h[1-3][^>]*>([^<]{1,80})<\/h[1-3]>/i);
      if (headingMatch?.[1]?.trim()) return headingMatch[1].trim();
    }
    return `${kind.toUpperCase()} #${ordinal}`;
  }
  if (kind === "markdown") {
    const heading = content.match(/^\s*#{1,3}\s+(.{1,80})$/m);
    if (heading?.[1]?.trim()) return heading[1].trim();
    return `Markdown #${ordinal}`;
  }
  const firstLine = content.trim().split("\n", 1)[0]?.trim() ?? "";
  const fileComment = firstLine.match(
    /^(?:\/\/|#|\/\*|<!--)\s*([A-Za-z0-9_./-]+\.[A-Za-z0-9]{1,8})\s*(?:\*\/|-->)?$/,
  );
  if (fileComment?.[1]) return fileComment[1];
  const label = lang.trim() ? lang.trim().toUpperCase() : "Code";
  return `${label} #${ordinal}`;
}

/** Extracts previewable HTML, SVG, Markdown, and code blocks from assistant rows in chronological order. */
export function extractArtifacts(rows: readonly TranscriptRow[]): ConversationArtifact[] {
  const out: ConversationArtifact[] = [];
  for (const row of rows) {
    if (row.kind !== "assistant") continue;
    let foundInBlocks = false;
    if (row.blocks?.length) {
      row.blocks.forEach((block, idx) => {
        const blockKind = block.kind ?? block.type;
        if (blockKind !== "code") return;
        const content = block.text ?? "";
        if (!content.trim()) return;
        foundInBlocks = true;
        const { lang, title } = fenceInfo(block.info);
        const kind = classifyArtifact(lang, content);
        const ordinal = out.length + 1;
        out.push({
          id: `${row.key}:b${idx}`,
          kind,
          lang,
          title: title ?? inferTitle(kind, lang, content, ordinal),
          content,
          rowKey: row.key,
        });
      });
    }
    if (!foundInBlocks && row.text) {
      FENCE_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      let idx = 0;
      while ((match = FENCE_RE.exec(row.text)) !== null) {
        const lang = match[1] ?? "";
        const content = match[2] ?? "";
        if (!content.trim()) continue;
        const kind = classifyArtifact(lang, content);
        const ordinal = out.length + 1;
        out.push({
          id: `${row.key}:t${idx++}`,
          kind,
          lang,
          title: inferTitle(kind, lang, content, ordinal),
          content,
          rowKey: row.key,
        });
      }
    }
  }
  return out;
}

/** Wraps HTML snippets and SVGs into a self-contained document for sandboxed iframe rendering. */
export function buildArtifactSrcDoc(artifact: ConversationArtifact): string {
  const trimmed = artifact.content.trim();
  if (artifact.kind === "svg") {
    return [
      "<!doctype html>",
      "<html><head><meta charset=\"utf-8\"><style>",
      "html,body{margin:0;padding:16px;min-height:100%;box-sizing:border-box;display:flex;align-items:center;justify-content:center;background:#fbfbfc;font-family:-apple-system,BlinkMacSystemFont,sans-serif;}",
      "svg{max-width:100%;height:auto;display:block;}",
      "</style></head><body>",
      trimmed,
      "</body></html>",
    ].join("");
  }
  if (/^<!doctype\s+html/i.test(trimmed) || /^<html[\s>]/i.test(trimmed)) {
    return artifact.content;
  }
  return [
    "<!doctype html>",
    "<html><head><meta charset=\"utf-8\"><style>",
    "body{margin:0;padding:16px;color:#1b2028;background:#ffffff;font-family:-apple-system,BlinkMacSystemFont,'SF Pro Text',system-ui,sans-serif;line-height:1.55;}",
    "</style></head><body>",
    artifact.content,
    "</body></html>",
  ].join("");
}

/** Builds a concise, structured review message referencing the selected artifact. */
export function formatArtifactFeedback(artifact: ConversationArtifact, note: string): string {
  const trimmed = note.trim();
  const label = artifact.lang ? `${artifact.kind}/${artifact.lang}` : artifact.kind;
  return `[Artifact feedback · ${artifact.title} (${label})]\n${trimmed}`;
}

function artifactIcon(kind: ArtifactKind) {
  switch (kind) {
    case "html":
      return LayoutTemplateIcon;
    case "svg":
      return ImageIcon;
    case "markdown":
      return FileTextIcon;
    default:
      return FileCode2Icon;
  }
}

function MarkdownPreview({ content }: { content: string }) {
  const lines = content.split("\n");
  const nodes: React.ReactNode[] = [];
  let inCode = false;
  let codeLines: string[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      if (inCode) {
        nodes.push(
          <pre
            key={`code-${i}`}
            className="my-2 overflow-x-auto rounded-[12px] border border-border bg-code p-3 font-mono text-xs leading-relaxed"
          >
            <code>{codeLines.join("\n")}</code>
          </pre>,
        );
        codeLines = [];
        inCode = false;
      } else {
        inCode = true;
      }
      continue;
    }
    if (inCode) {
      codeLines.push(line);
      continue;
    }
    if (!line.trim()) {
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      nodes.push(
        <div
          key={`h-${i}`}
          className={cn(
            "font-semibold tracking-[-0.02em] text-foreground",
            level === 1 ? "pt-1 text-base" : level === 2 ? "pt-1 text-[14.5px]" : "text-sm",
          )}
        >
          {heading[2]}
        </div>,
      );
      continue;
    }
    const quote = line.match(/^>\s?(.*)$/);
    if (quote) {
      nodes.push(
        <blockquote
          key={`q-${i}`}
          className="border-l-2 border-border pl-3 text-[13px] text-muted-foreground italic"
        >
          {quote[1]}
        </blockquote>,
      );
      continue;
    }
    const bullet = line.match(/^\s*(?:[-*+]|\d+\.)\s+(.*)$/);
    if (bullet) {
      nodes.push(
        <div key={`li-${i}`} className="flex items-baseline gap-2 pl-2 text-[13.5px] leading-relaxed">
          <span aria-hidden="true" className="text-muted-foreground">
            •
          </span>
          <span className="min-w-0 flex-1">{bullet[1]}</span>
        </div>,
      );
      continue;
    }
    nodes.push(
      <p key={`p-${i}`} className="text-[13.5px] leading-relaxed text-foreground/92">
        {line}
      </p>,
    );
  }
  if (inCode && codeLines.length) {
    nodes.push(
      <pre
        key="code-tail"
        className="my-2 overflow-x-auto rounded-[12px] border border-border bg-code p-3 font-mono text-xs leading-relaxed"
      >
        <code>{codeLines.join("\n")}</code>
      </pre>,
    );
  }

  return <div className="space-y-2 p-4 select-text">{nodes}</div>;
}

function CodePreview({ artifact }: { artifact: ConversationArtifact }) {
  const pseudoPath = artifact.lang ? `artifact.${artifact.lang}` : "artifact.txt";
  const lines = artifact.content.split("\n");
  return (
    <div className="overflow-auto bg-code p-3 font-mono text-xs leading-relaxed select-text">
      <table className="w-full border-collapse">
        <tbody>
          {lines.map((line, index) => (
            <tr key={index}>
              <td className="w-9 pr-3 text-right align-top text-[11px] text-muted-foreground/60 tabular-nums select-none">
                {index + 1}
              </td>
              <td className="whitespace-pre text-foreground/92">{code(line, pseudoPath)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ArtifactsPanel({ zh }: { zh: boolean }) {
  const rows = useRemoteStore((s) => s.rows);
  const online = useRemoteStore((s) => s.online);
  const readOnly = useRemoteStore((s) => Boolean(s.chat?.readOnly));
  const sendPrompt = useRemoteStore((s) => s.sendPrompt);
  const toast = useRemoteStore((s) => s.toast);

  const copy = getCopy(zh ? "zh" : "en");
  const artifacts = useMemo(() => extractArtifacts(rows), [rows]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [copied, setCopied] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [sending, setSending] = useState(false);

  const active = useMemo(() => {
    if (artifacts.length === 0) return null;
    if (selectedId) {
      const hit = artifacts.find((a) => a.id === selectedId);
      if (hit) return hit;
    }
    return artifacts[artifacts.length - 1];
  }, [artifacts, selectedId]);

  const canRenderPreview = active ? active.kind !== "code" : false;
  const effectiveMode = canRenderPreview ? viewMode : "source";

  const handleCopy = async () => {
    if (!active) return;
    try {
      await navigator.clipboard.writeText(active.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard permission errors.
    }
  };

  const handleSendFeedback = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!active || !feedback.trim() || sending || !online || readOnly) return;
    setSending(true);
    try {
      const ok = await sendPrompt(formatArtifactFeedback(active, feedback));
      if (ok) {
        setFeedback("");
        toast(copy.artifacts.feedbackSent, "success");
      }
    } finally {
      setSending(false);
    }
  };

  if (!active) {
    return (
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 p-8 text-center">
        <LayoutTemplateIcon className="size-7 text-muted-foreground/60" />
        <p className="text-sm font-medium text-foreground">{copy.artifacts.emptyTitle}</p>
        <p className="max-w-xs text-xs leading-relaxed text-muted-foreground">
          {copy.artifacts.emptyDesc}
        </p>
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-background text-foreground">
      {/* Artifact switcher + view mode controls */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/80 bg-card/60 px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="truncate text-xs font-semibold text-foreground">{active.title}</span>
            <Badge variant="outline" size="sm" className="shrink-0 font-mono uppercase">
              {copy.artifacts.kinds[active.kind] ?? active.kind}
            </Badge>
            <span className="shrink-0 text-[11px] text-muted-foreground tabular-nums">
              {copy.artifacts.count(artifacts.length)}
            </span>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {canRenderPreview ? (
              <div className="inline-flex rounded-full bg-secondary p-0.5 text-[11px]">
                <button
                  type="button"
                  aria-pressed={effectiveMode === "preview"}
                  onClick={() => setViewMode("preview")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 font-medium transition-colors",
                    effectiveMode === "preview"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <EyeIcon className="size-3" />
                  <span>{copy.artifacts.previewMode}</span>
                </button>
                <button
                  type="button"
                  aria-pressed={effectiveMode === "source"}
                  onClick={() => setViewMode("source")}
                  className={cn(
                    "inline-flex cursor-pointer items-center gap-1 rounded-full px-2 py-0.5 font-medium transition-colors",
                    effectiveMode === "source"
                      ? "bg-card text-foreground shadow-xs"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  <Code2Icon className="size-3" />
                  <span>{copy.artifacts.sourceMode}</span>
                </button>
              </div>
            ) : null}

            <Button
              type="button"
              variant="ghost-muted"
              size="xs-pill"
              onClick={() => void handleCopy()}
              aria-label={copy.artifacts.copy}
            >
              {copied ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
              <span>{copied ? copy.artifacts.copied : copy.artifacts.copy}</span>
            </Button>
          </div>
        </div>

        {artifacts.length > 1 ? (
          <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
            {artifacts.map((item) => {
              const Icon = artifactIcon(item.kind);
              const isSelected = item.id === active.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedId(item.id)}
                  className={cn(
                    "inline-flex max-w-[180px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                    isSelected
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
                  )}
                >
                  <Icon className="size-3 shrink-0" />
                  <span className="truncate">{item.title}</span>
                </button>
              );
            })}
          </div>
        ) : null}
      </div>

      {/* Preview / Source canvas */}
      <div className="flex min-h-0 flex-1 flex-col overflow-auto">
        {effectiveMode === "preview" && (active.kind === "html" || active.kind === "svg") ? (
          // Omit `allow-same-origin` so untrusted generated HTML/SVG stays isolated in an opaque origin.
          <iframe
            key={active.id}
            title={active.title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={buildArtifactSrcDoc(active)}
            className="min-h-0 w-full flex-1 border-0 bg-white"
          />
        ) : effectiveMode === "preview" && active.kind === "markdown" ? (
          <MarkdownPreview content={active.content} />
        ) : (
          <CodePreview artifact={active} />
        )}
      </div>

      {/* Quick feedback composer back to the active Agent */}
      <form
        onSubmit={(e) => void handleSendFeedback(e)}
        className="flex shrink-0 items-center gap-2 border-t border-border bg-card px-3 py-2"
      >
        <Input
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          disabled={!online || readOnly || sending}
          placeholder={copy.artifacts.feedbackPlaceholder}
          aria-label={copy.artifacts.feedbackPlaceholder}
          className="h-8 flex-1 text-xs"
        />
        <Button
          type="submit"
          size="sm-pill"
          disabled={!feedback.trim() || !online || readOnly || sending}
          className="h-8 shrink-0 px-3"
        >
          <SendIcon className="size-3" />
          <span>{copy.artifacts.sendFeedback}</span>
        </Button>
      </form>
    </div>
  );
}
