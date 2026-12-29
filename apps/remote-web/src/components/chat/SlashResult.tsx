//! Shows live session information without adding a prompt or changing the transcript.
import { XIcon } from "lucide-react";
import type { Copy } from "~/lib/i18n";
import type { ChatPayload } from "~/lib/protocol";
import { ContextDetails } from "./ContextMeter";
import { contextLabel } from "./context";

export type SlashView = "status" | "context" | "skills" | "mcp";

export function SlashResult({
  view,
  chat,
  copy,
  workspace,
  agent,
  close,
}: {
  view: SlashView;
  chat: ChatPayload | null;
  copy: Copy;
  workspace?: string;
  agent: string;
  close: () => void;
}) {
  const c = copy.composer;
  const title = { status: c.sessionStatus, context: c.context, skills: c.skills, mcp: c.tools }[view];
  const queued = (chat?.queued?.length ?? 0) + (chat?.codexQueue?.length ?? 0);
  const state = chat?.asked?.length
    ? copy.status.waiting
    : chat?.running
      ? copy.status.running
      : copy.status.idle;
  const entries = view === "skills" ? chat?.context?.skills : chat?.context?.mcp;
  const status = [
    [
      "Agent",
      [copy.agents[agent] ?? agent, state, queued ? copy.queue.heading(queued) : ""]
        .filter(Boolean)
        .join(" · "),
    ],
    [c.workspace, workspace],
    [c.model, chat?.modelName || chat?.model || chat?.modelId || c.agentDefault],
    [c.mode, chat?.mode && (copy.modes[chat.mode] ?? chat.mode)],
    [c.context, contextLabel(chat?.context?.used, chat?.context?.limit)],
  ];
  return (
    <section
      aria-label={title}
      className="composer-glass mb-2 max-h-[min(38vh,20rem)] overflow-auto overscroll-contain rounded-[16px] px-3.5 py-2.5 text-xs"
    >
      <div className="mb-1 flex items-center gap-2">
        <code className="font-semibold">/{view}</code>
        <span className="text-muted-foreground">{title}</span>
        <button
          type="button"
          className="ml-auto cursor-pointer rounded-full p-1.5 hover:bg-accent"
          aria-label={c.close}
          onClick={close}
        >
          <XIcon className="size-3.5" />
        </button>
      </div>
      {view === "status" ? (
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 tabular-nums">
          {status.map(
            ([name, value]) =>
              value && (
                <div className="contents" key={name}>
                  <dt className="text-muted-foreground">{name}</dt>
                  <dd className="truncate" title={value}>
                    {value}
                  </dd>
                </div>
              ),
          )}
        </dl>
      ) : view === "context" ? (
        <ContextDetails data={chat?.context} zh={copy.zh} />
      ) : entries?.length ? (
        <ul className="space-y-1 font-mono [overflow-wrap:anywhere]">
          {entries.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      ) : (
        <p className="text-muted-foreground">{entries ? c.emptyCatalog : c.noCatalog}</p>
      )}
    </section>
  );
}
