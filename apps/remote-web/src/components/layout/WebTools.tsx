//! Provides browser-safe workspace actions without the desktop application's native bridge.
import { useState } from "react";
import { Globe, MessageCircle, SquareTerminal } from "lucide-react";
import { useRemoteStore } from "~/transport/store";
import { Dialog, DialogHeader, DialogPopup } from "../ui/dialog";
import { ShellCommandBlock } from "../chat/WorkStep";
import { browserAddress } from "./browser";

export function TerminalOutput({ zh }: { zh: boolean }) {
  const rows = useRemoteStore((state) => state.rows);
  const commands = rows.filter((row) => row.tool?.command || row.tool?.kind === "run");
  return (
    <div className="min-h-0 overflow-y-auto px-5 pb-6">
      {!commands.length && <p className="py-4 text-sm text-muted-foreground">{zh ? "本会话还没有命令记录" : "No commands in this chat yet"}</p>}
      {commands.slice().reverse().map((row) => (
        <div key={row.key} className="border-b py-2">
          <ShellCommandBlock command={row.tool?.command || row.tool?.detail || row.tool?.title} output={row.tool?.output ?? row.text} />
        </div>
      ))}
    </div>
  );
}

export function AddressForm({ zh }: { zh: boolean }) {
  const rows = useRemoteStore((state) => state.rows);
  const links = new Set<string>();
  for (const row of rows.slice().reverse()) {
    for (const block of row.blocks ?? []) {
      for (const run of block.runs ?? []) {
        const target = run.href ?? run.text;
        const link = /^https?:\/\//i.test(target) && browserAddress(target);
        if (link) links.add(link);
      }
    }
  }
  const [address, setAddress] = useState("");
  const url = address.trim() ? browserAddress(address) : null;
  return (
    <form className="flex flex-col gap-3 p-5 pb-[max(1.5rem,env(safe-area-inset-bottom))]" onSubmit={(event) => {
      event.preventDefault();
      if (url) window.open(url, "_blank", "noopener,noreferrer");
    }}>
      <input inputMode="url" autoCapitalize="none" spellCheck={false} aria-label={zh ? "网址" : "URL"}
        className="min-w-0 rounded-xl border px-3 py-2 text-base" placeholder="https://example.com"
        value={address} onChange={(event) => setAddress(event.target.value)} />
      {address && !url && <p role="alert" className="text-sm">{zh ? "请输入有效的 HTTP 或 HTTPS 网址" : "Enter an HTTP or HTTPS URL"}</p>}
      <button disabled={!url} className="rounded-full bg-foreground py-2.5 text-sm text-background disabled:opacity-40">
        {zh ? "在新标签页打开" : "Open in new tab"}
      </button>
      {links.size > 0 && (
        <div className="max-h-[35dvh] overflow-auto border-t pt-3">
          <p className="text-xs text-muted-foreground">{zh ? "会话中的链接" : "Links in this chat"}</p>
          {Array.from(links, (href) => (
            <a key={href} href={href} target="_blank" rel="noopener noreferrer" className="block truncate py-3 text-sm underline">{href}</a>
          ))}
        </div>
      )}
    </form>
  );
}

export function useWebTools(zh: boolean) {
  const place = useRemoteStore((state) => state.place);
  const [panel, show] = useState<"browser" | "terminal" | null>(null);
  const [origin, setOrigin] = useState<{ workspace: string; session: string } | null>(null);
  const workspace = place?.workspace;
  const returning = origin && origin.workspace === workspace && (place?.kind !== "session" || place.session !== origin.session);
  const browser = zh ? "浏览器" : "Browser";
  const terminal = zh ? "终端输出" : "Terminal output";
  const actions = [
    { icon: SquareTerminal, label: terminal, run: () => show("terminal") },
    { icon: Globe, label: browser, run: () => show("browser") },
  ];
  if (workspace && !workspace.startsWith("ssh://") && (returning || place.kind === "session")) {
    actions.push({
      icon: MessageCircle,
      label: returning ? (zh ? "返回主对话" : "Return to main chat") : (zh ? "侧边对话" : "Side chat"),
      run: () => {
        const store = useRemoteStore.getState();
        store.setDiffPanelOpen(false);
        if (returning) {
          store.selectSession(origin.session);
          setOrigin(null);
        } else if (place.kind === "session") {
          setOrigin({ workspace, session: place.session });
          store.startDraft(workspace, place.agent ?? undefined);
        }
      },
    });
  }
  const dialog = panel && (
    <Dialog open onOpenChange={(open) => { if (!open) show(null); }}>
      <DialogPopup>
        <DialogHeader title={panel === "browser" ? browser : terminal} description={panel === "browser"
          ? (zh ? "使用当前设备打开网址。localhost 指向当前设备，不是远程电脑。" : "Opens on this device. Localhost refers to this device, not the remote computer.")
          : (zh ? "只读 · 当前会话中 Agent 执行的命令和输出" : "Read only · Commands run by the agent in this chat")} />
        {panel === "browser" ? <AddressForm zh={zh} /> : <TerminalOutput zh={zh} />}
      </DialogPopup>
    </Dialog>
  );
  return { actions, dialog };
}
