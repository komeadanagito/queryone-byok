//! Displays the current agent viewport separately from persisted conversation rows.
import { useWorkspaceApi } from "~/transport/store";
import { RefreshCwIcon, XIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export function TerminalScreen({view, zh}: {view:{session:string;command:string;unconfirmed?:boolean}; zh:boolean}) {
  const workspaceApi = useWorkspaceApi();
  const output = useRef<HTMLPreElement>(null);
  const follow = useRef(true);
  const [screen, setScreen] = useState<string | null>();
  const [revision, refresh] = useState(0);
  useLayoutEffect(() => {
    const el = output.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
  }, [screen]);
  useEffect(() => {
    follow.current = true;
    let cancelled = false;
    let timer: number | undefined;
    setScreen(undefined);
    async function read(attempt: number) {
      const reply = await workspaceApi.getState().sendCommand({type:"terminal_screen", session:view.session});
      if (cancelled) return;
      setScreen(reply.type === "done" ? reply.screen ?? null : null);
      // The TUI may paint a frame after the paste acknowledgement.
      if (view.command && attempt < 2 && reply.type === "done") {
        timer = window.setTimeout(() => void read(attempt + 1), attempt ? 900 : 350);
      }
    }
    void read(0);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [view, revision]);
  const label = zh ? "刷新原终端" : "Refresh terminal";
  return <section className="dropdown-glass mb-2 min-w-0 overflow-hidden rounded-[16px] p-3 text-xs">
    <div className="flex items-center gap-2 text-muted-foreground">
      <span>{zh ? "原终端 · 只读" : "Original terminal · Read only"}</span>
      {view.unconfirmed && <span>{zh ? "发送未确认 · 已保留草稿" : "Unconfirmed · Draft saved"}</span>}
      <code className="min-w-0 flex-1 truncate">{view.command}</code>
      <button type="button" title={label} aria-label={label} className="cursor-pointer p-1" onClick={() => refresh(n => n + 1)}><RefreshCwIcon className="size-4"/></button>
      <button type="button" aria-label={zh ? "关闭" : "Close"} className="cursor-pointer p-1" onClick={() => workspaceApi.setState({terminalView:null})}><XIcon className="size-4"/></button>
    </div>
    <pre ref={output} onScroll={e => {
      const el = e.currentTarget;
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 1;
    }} className="mt-2 max-h-[min(32vh,320px)] select-text overflow-auto overscroll-contain whitespace-pre font-mono leading-5">{screen === undefined ? "…" : screen || (zh ? "暂时无法读取原终端，请检查连接后刷新。" : "Terminal unavailable. Check the connection and refresh.")}</pre>
  </section>;
}
