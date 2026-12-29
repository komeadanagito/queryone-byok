//! Follows one terminal viewport or that conversation's redacted Codex output.
import { RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useWorkspaceApi } from "~/transport/store";

type Frame = { source: "terminal" | "session"; text: string };

export function TerminalScreen({
  view,
  zh,
}: {
  view: { session: string; command: string; unconfirmed?: boolean };
  zh: boolean;
}) {
  const api = useWorkspaceApi();
  const output = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const [frame, setFrame] = useState<Frame | null>();
  const [revision, refresh] = useState(0);

  useLayoutEffect(() => {
    const el = output.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [frame]);

  useEffect(() => {
    let cancelled = false;
    let reading = false;
    let timer: number | undefined;
    let attempt = 0;
    async function read() {
      if (cancelled || reading || document.hidden) return;
      reading = true;
      const reply = await api.getState().sendCommand({
        type: "terminal_screen",
        session: view.session,
        includeOutput: true,
      });
      reading = false;
      if (cancelled) return;
      let next: Frame | null = null;
      if (reply.type === "done") {
        if (reply.screen) next = { source: "terminal", text: reply.screen };
        else if (reply.sessionOutput != null) next = { source: "session", text: reply.sessionOutput };
      }
      setFrame((prev) => {
        if (prev && prev.source === next?.source && prev.text === next.text) return prev;
        return next;
      });
      // The TUI may paint a frame just after acknowledging a slash command.
      const delay = view.command && attempt < 2 ? 350 : next ? 1500 : 5000;
      attempt++;
      timer = window.setTimeout(read, delay);
    }
    const visibility = () => {
      window.clearTimeout(timer);
      void read();
    };
    document.addEventListener("visibilitychange", visibility);
    void read();
    return () => {
      cancelled = true;
      document.removeEventListener("visibilitychange", visibility);
      window.clearTimeout(timer);
    };
  }, [api, view, revision]);

  const label = zh ? "刷新原终端" : "Refresh terminal";
  const session = frame?.source === "session";
  const title = session
    ? zh
      ? "Codex · 会话输出"
      : "Codex · Session output"
    : zh
      ? "原终端 · 只读"
      : "Original terminal · Read only";
  const empty = session
    ? zh
      ? "等待会话输出…"
      : "Waiting for session output…"
    : zh
      ? "暂时无法读取原终端，请检查连接后刷新。"
      : "Terminal unavailable. Check the connection and refresh.";
  return (
    <section className="dropdown-glass mb-2 min-w-0 overflow-hidden rounded-[16px] p-3 text-xs">
      <div className="flex items-center gap-2 text-muted-foreground">
        <span>{title}</span>
        {view.unconfirmed && <span>{zh ? "发送未确认 · 已保留草稿" : "Unconfirmed · Draft saved"}</span>}
        <code className="min-w-0 flex-1 truncate">{view.command}</code>
        <button
          type="button"
          title={label}
          aria-label={label}
          className="cursor-pointer p-1"
          onClick={() => refresh((n) => n + 1)}
        >
          <RefreshCwIcon className="size-4" />
        </button>
        <button
          type="button"
          aria-label={zh ? "关闭" : "Close"}
          className="cursor-pointer p-1"
          onClick={() => api.setState({ terminalView: null })}
        >
          <XIcon className="size-4" />
        </button>
      </div>
      <pre
        ref={output}
        onScroll={(event) => {
          const el = event.currentTarget;
          follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 2;
        }}
        className={`mt-2 max-h-[min(32vh,320px)] select-text overflow-auto overscroll-contain font-mono leading-5 ${session ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"}`}
      >
        {frame === undefined ? "…" : frame?.text || empty}
      </pre>
    </section>
  );
}
