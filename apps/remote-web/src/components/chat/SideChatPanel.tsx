//! Lightweight non-polluting Side Q&A drawer wired to the server `side_chat` command.
import {
  CheckIcon,
  CopyIcon,
  EraserIcon,
  MessageSquareQuoteIcon,
  SendIcon,
  SparklesIcon,
  TextSelectIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Sheet, Spinner, Textarea } from "~/components/ui/primitives";
import { getCopy } from "~/lib/i18n";
import { useRemoteStore } from "~/transport/store";

export function SideChatPanelBody({ onClose }: { onClose?: () => void }) {
  const locale = useRemoteStore((s) => s.locale);
  const place = useRemoteStore((s) => s.place);
  const online = useRemoteStore((s) => s.online);
  const selection = useRemoteStore((s) => s.sideChatSelection);
  const sideChatBySession = useRemoteStore((s) => s.sideChatBySession);
  const setSideChatSelection = useRemoteStore((s) => s.setSideChatSelection);
  const clearSideChat = useRemoteStore((s) => s.clearSideChat);
  const askSideChat = useRemoteStore((s) => s.askSideChat);

  const copy = getCopy(locale);
  const [question, setQuestion] = useState("");
  const [asking, setAsking] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const sessionId = place?.kind === "session" ? place.session : null;
  const entries = sessionId ? (sideChatBySession[sessionId] ?? []) : [];

  const captureBrowserSelection = () => {
    if (typeof window === "undefined") return;
    const picked = window.getSelection?.()?.toString().trim() ?? "";
    if (picked) {
      setSideChatSelection(picked);
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1400);
    } catch {
      // Ignore clipboard failures.
    }
  };

  const handleAsk = async (event?: React.FormEvent) => {
    event?.preventDefault();
    if (!sessionId || !online || asking || !question.trim()) return;
    setAsking(true);
    try {
      const reply = await askSideChat(question, selection);
      if (reply) {
        setQuestion("");
      }
    } finally {
      setAsking(false);
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      {/* Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <div className="grid size-7 shrink-0 place-items-center rounded-lg bg-secondary text-foreground">
            <MessageSquareQuoteIcon className="size-4" />
          </div>
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold tracking-[-0.02em] text-foreground">
              {copy.sideChat.title}
            </h2>
            <p className="truncate text-[11px] text-muted-foreground">{copy.sideChat.subtitle}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {sessionId && entries.length > 0 ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="xs-pill"
              onClick={() => clearSideChat(sessionId)}
              title={copy.sideChat.clearHistory}
            >
              <EraserIcon className="size-3" />
              <span>{copy.sideChat.clearHistory}</span>
            </Button>
          ) : null}
          {onClose ? (
            <Button
              type="button"
              variant="ghost-muted"
              size="icon-sm-pill"
              aria-label={copy.sideChat.close}
              onClick={onClose}
            >
              <XIcon className="size-4" />
            </Button>
          ) : null}
        </div>
      </div>

      {/* Optional selected code/context box */}
      <div className="shrink-0 space-y-1.5 border-b border-border/80 bg-card/60 px-4 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] font-medium text-muted-foreground">
            {copy.sideChat.selectionLabel}
          </span>
          <div className="flex items-center gap-1">
            <Button
              type="button"
              variant="ghost-muted"
              size="xs-pill"
              onClick={captureBrowserSelection}
            >
              <TextSelectIcon className="size-3" />
              <span>{copy.sideChat.useSelection}</span>
            </Button>
            {selection ? (
              <Button
                type="button"
                variant="ghost-muted"
                size="xs-pill"
                onClick={() => setSideChatSelection("")}
              >
                <span>{copy.sideChat.clearSelection}</span>
              </Button>
            ) : null}
          </div>
        </div>
        <Textarea
          rows={2}
          value={selection}
          onChange={(e) => setSideChatSelection(e.target.value)}
          placeholder={copy.sideChat.selectionPlaceholder}
          aria-label={copy.sideChat.selectionLabel}
          className="max-h-28 font-mono text-xs leading-relaxed"
        />
      </div>

      {/* Isolated Q&A history */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {!sessionId ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs text-muted-foreground">
            <SparklesIcon className="size-5 opacity-60" />
            <p>{copy.sideChat.noSession}</p>
          </div>
        ) : entries.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-xs leading-relaxed text-muted-foreground">
            <SparklesIcon className="size-5 opacity-60" />
            <p className="max-w-xs">{copy.sideChat.empty}</p>
          </div>
        ) : (
          <div className="space-y-4">
            {entries.map((entry) => (
              <div key={entry.id} className="space-y-2">
                <div className="flex flex-col items-end gap-1">
                  {entry.selection ? (
                    <pre className="max-h-24 w-full overflow-auto rounded-[12px] border border-border/80 bg-code px-3 py-2 font-mono text-[11px] leading-relaxed text-muted-foreground whitespace-pre-wrap break-words">
                      {entry.selection}
                    </pre>
                  ) : null}
                  <div className="max-w-[90%] rounded-[16px] bg-message px-3.5 py-2 text-[13px] leading-relaxed text-message-foreground whitespace-pre-wrap break-words select-text">
                    {entry.question}
                  </div>
                </div>

                <div className="rounded-[16px] border border-border bg-card px-3.5 py-2.5 text-[13px] leading-relaxed text-foreground/92 select-text">
                  <div className="whitespace-pre-wrap break-words">{entry.answer}</div>
                  <div className="mt-2 flex items-center justify-between gap-2 border-t border-border/60 pt-1.5 text-[11px] text-muted-foreground">
                    {entry.model ? (
                      <Badge variant="outline" size="sm" className="font-mono text-[10px]">
                        {entry.model}
                      </Badge>
                    ) : (
                      <span />
                    )}
                    <button
                      type="button"
                      onClick={() => void handleCopy(entry.id, entry.answer)}
                      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-accent hover:text-foreground"
                    >
                      {copiedId === entry.id ? (
                        <CheckIcon className="size-3 text-success" />
                      ) : (
                        <CopyIcon className="size-3" />
                      )}
                      <span>{copiedId === entry.id ? copy.timeline.copied : copy.timeline.copy}</span>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Question composer */}
      <form
        onSubmit={(e) => void handleAsk(e)}
        className="shrink-0 space-y-2 border-t border-border bg-card px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
      >
        <Textarea
          rows={2}
          value={question}
          disabled={!sessionId || !online || asking}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder={copy.sideChat.questionPlaceholder}
          aria-label={copy.sideChat.questionPlaceholder}
          className="max-h-32 text-sm"
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void handleAsk();
            }
          }}
        />
        <div className="flex items-center justify-end">
          <Button
            type="submit"
            size="sm-pill"
            disabled={!sessionId || !online || asking || !question.trim()}
          >
            {asking ? <Spinner className="size-3" /> : <SendIcon className="size-3" />}
            <span>{asking ? copy.sideChat.asking : copy.sideChat.send}</span>
          </Button>
        </div>
      </form>
    </div>
  );
}

export function SideChatPanel() {
  const open = useRemoteStore((s) => s.sideChatOpen);
  const setSideChatOpen = useRemoteStore((s) => s.setSideChatOpen);
  if (!open) return null;
  return (
    <Sheet open={open} onOpenChange={(next) => setSideChatOpen(next)} side="right">
      <SideChatPanelBody onClose={() => setSideChatOpen(false)} />
    </Sheet>
  );
}
