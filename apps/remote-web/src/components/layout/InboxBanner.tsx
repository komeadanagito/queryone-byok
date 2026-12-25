//! Compact pinned workspace inbox bar listing every session awaiting approval or input with 1-click jump.
import { ArrowUpRightIcon, BellRingIcon } from "lucide-react";
import { useMemo } from "react";

import { AgentIcon } from "~/components/brand/AgentIcon";
import { getCopy } from "~/lib/i18n";
import type { OverviewPayload } from "~/lib/protocol";
import { cn, workspaceTitle } from "~/lib/utils";
import { useRemoteStore } from "~/transport/store";

export interface InboxItem {
  sessionId: string;
  label: string;
  workspaceId: string;
  workspaceTitle: string;
  agent?: string | null;
  updatedAt: number;
}

/** Collects every session across all workspaces currently awaiting approval or user input. */
export function collectWaitingSessions(overview: OverviewPayload | null): InboxItem[] {
  if (!overview) return [];
  const items: InboxItem[] = [];
  for (const ws of overview.workspaces) {
    const title = workspaceTitle(ws);
    for (const chat of ws.chats) {
      if (chat.state !== "waiting") continue;
      items.push({
        sessionId: chat.id,
        label: chat.label?.trim() || "",
        workspaceId: ws.id,
        workspaceTitle: title,
        agent: chat.agent,
        updatedAt: chat.updatedAt ?? 0,
      });
    }
  }
  return items.sort((a, b) => b.updatedAt - a.updatedAt);
}

export function InboxBanner() {
  const overview = useRemoteStore((s) => s.overview);
  const place = useRemoteStore((s) => s.place);
  const locale = useRemoteStore((s) => s.locale);
  const selectSession = useRemoteStore((s) => s.selectSession);

  const items = useMemo(() => collectWaitingSessions(overview), [overview]);
  if (items.length === 0) return null;

  const copy = getCopy(locale);
  const activeSessionId = place?.kind === "session" ? place.session : null;
  const multiWorkspace = new Set(items.map((item) => item.workspaceId)).size > 1;

  return (
    <div
      role="region"
      aria-label={copy.inbox.label}
      className="flex shrink-0 items-center gap-2 border-b border-warning/25 bg-warning-surface px-3 py-1.5 text-xs sm:px-(--workspace-gutter-start)"
    >
      <div className="flex shrink-0 items-center gap-1.5 font-medium text-warning-foreground tabular-nums">
        <BellRingIcon className="size-3.5 shrink-0" />
        <span>{copy.inbox.count(items.length)}</span>
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto [scrollbar-width:none]">
        {items.map((item) => {
          const isCurrent = activeSessionId === item.sessionId;
          const title = item.label || copy.untitled;
          return (
            <button
              key={item.sessionId}
              type="button"
              aria-current={isCurrent ? "true" : undefined}
              title={multiWorkspace ? `${item.workspaceTitle} / ${title}` : title}
              onClick={() => selectSession(item.sessionId)}
              className={cn(
                "inline-flex max-w-[240px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                isCurrent
                  ? "border-warning/60 bg-card text-foreground shadow-xs"
                  : "border-warning/25 bg-card/75 text-foreground/90 hover:border-warning/50 hover:bg-card",
              )}
            >
              <AgentIcon agent={item.agent ?? "cursor"} className="size-3.5 shrink-0" />
              {multiWorkspace ? (
                <span className="max-w-[72px] truncate text-muted-foreground">
                  {item.workspaceTitle}
                </span>
              ) : null}
              <span className="truncate">{title}</span>
              {isCurrent ? (
                <span className="shrink-0 text-[10px] text-warning-foreground">
                  {copy.inbox.current}
                </span>
              ) : (
                <ArrowUpRightIcon className="size-3 shrink-0 opacity-65" />
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
