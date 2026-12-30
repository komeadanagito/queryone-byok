//! Switches local projects without replacing the IDE window or duplicating the chat branch chooser.
import { useLayoutEffect, useRef, useState } from "react";
import { Check, ChevronDown, FolderPlus, Search } from "lucide-react";
import { Popover, PopoverTrigger } from "~/components/ui/popover";
import { MenuPopup } from "./MenuPopup";
import { ideInsets } from "~/lib/platform";
import { workspaceTitle } from "~/lib/utils";
import { useRemoteStore } from "~/transport/store";
import { WorkspaceSwitch } from "../WorkspaceSwitch";
import { ChatIcon, PanelIcon } from "./WindowIcons";

function Initials({ name }: { name: string }) {
  const parts = name.split(/[\s._-]+/).filter(Boolean);
  const initials = parts.length > 1 ? parts[0]![0] + parts[1]![0]! : name.slice(0, 2);
  return (
    <span className="ide-initials" aria-hidden>
      {initials.toUpperCase()}
    </span>
  );
}

function ProjectSwitcher({ name, root, zh }: { name: string; root: string; zh: boolean }) {
  const [open, setOpen] = useState(false);
  const workspaces = useRemoteStore((s) => s.overview?.workspaces);
  const label = zh ? "切换项目" : "Switch project";
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger className="ide-project-switch" aria-label={label} title={root}>
        <Initials name={name} />
        <span className="truncate">{name}</span>
        <ChevronDown size={14} />
      </PopoverTrigger>
      <MenuPopup className="ide-project-menu w-80 text-[13px]" aria-label={label}>
        <div className="max-h-[55vh] overflow-y-auto">
          {workspaces
            ?.filter((ws) => !ws.id.startsWith("ssh://"))
            .map((ws) => {
              const title = workspaceTitle(ws);
              return (
                <button
                  key={ws.id}
                  title={ws.id}
                  aria-current={root === ws.id}
                  className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:bg-accent"
                  onClick={() => {
                    setOpen(false);
                    if (root === ws.id) return;
                    const store = useRemoteStore.getState();
                    store.setDiffPanelOpen(false);
                    if (ws.chats[0]) store.selectSession(ws.chats[0].id);
                    else store.startDraft(ws.id);
                  }}
                >
                  <Initials name={title} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{title}</span>
                    <span className="block truncate text-xs text-muted-foreground">{ws.id}</span>
                  </span>
                  {ws.id === root && <Check size={15} className="shrink-0 text-blue-500" />}
                </button>
              );
            })}
        </div>
        <div className="mt-1 border-t pt-1">
          <button
            className="flex w-full items-center gap-2 rounded-md p-2 hover:bg-accent"
            onClick={() => {
              setOpen(false);
              useRemoteStore.getState().setAddProjectOpen(true);
            }}
          >
            <FolderPlus size={16} />
            {zh ? "打开项目…" : "Open Project…"}
          </button>
        </div>
      </MenuPopup>
    </Popover>
  );
}

export function Toolbar({
  controls,
  name,
  root,
  zh,
  native,
  terminal,
  chat,
  toggleTerminal,
  toggleChat,
  search,
  exit,
}: {
  controls?: React.ReactNode;
  name: string;
  root: string;
  zh: boolean;
  native: boolean;
  terminal: boolean;
  chat: boolean;
  toggleTerminal: () => void;
  toggleChat: () => void;
  search: () => void;
  exit: () => void;
}) {
  const insets = ideInsets(native);
  const gap = useRef<HTMLDivElement>(null);
  const brand = window.frameElement?.ownerDocument.querySelector("[data-agent-brand]");
  const [start, setStart] = useState(insets?.start);
  useLayoutEffect(() => {
    if (!brand) return;
    // The native wordmark can grow when Windows loads its actual system font.
    const align = () => setStart(Math.ceil(brand.getBoundingClientRect().right) + 12);
    const observer = new ResizeObserver(align);
    observer.observe(brand);
    align();
    return () => observer.disconnect();
  }, [brand]);
  useLayoutEffect(() => {
    const spacer = gap.current;
    const frame = window.frameElement;
    if (!spacer || !frame || !native) return;
    // The host owns window dragging. Only the unused flex space can intercept pointer input.
    const style = frame.ownerDocument.documentElement.style;
    const align = () => {
      const rect = spacer.getBoundingClientRect();
      style.setProperty("--ide-drag-left", Math.ceil(rect.left) + "px");
      style.setProperty("--ide-drag-right", Math.ceil(window.innerWidth - rect.right) + "px");
    };
    const observer = new ResizeObserver(align);
    for (const item of spacer.parentElement!.children) observer.observe(item);
    align();
    return () => {
      observer.disconnect();
      style.removeProperty("--ide-drag-left");
      style.removeProperty("--ide-drag-right");
    };
  }, [native, start]);
  const tools = [
    {
      title: zh ? "随处搜索" : "Search Everywhere",
      icon: <Search size={20} strokeWidth={1.8} aria-hidden />,
      run: search,
    },
    ...(native
      ? [
          {
            title: zh ? "终端" : "Terminal",
            icon: <PanelIcon side="bottom" />,
            run: toggleTerminal,
            pressed: terminal,
          },
        ]
      : []),
    { title: zh ? "对话栏" : "Chat panel", icon: <ChatIcon />, run: toggleChat, pressed: chat },
  ];
  return (
    <header data-ide-toolbar="" style={{ paddingInlineStart: start, paddingInlineEnd: insets?.end }}>
      {!brand && (
        <span className="q-wordmark">
          QueryOne<span className="q-wordmark-badge">byok</span>
        </span>
      )}
      <ProjectSwitcher name={name} root={root} zh={zh} />
      <div ref={gap} className="min-w-[46px] flex-1 self-stretch" aria-hidden />
      {controls}
      <div className="flex shrink-0 items-center gap-1">
        {tools.map(({ icon, title, run, pressed }) => (
          <button
            key={title}
            className="ide-icon"
            aria-pressed={pressed}
            onClick={run}
            title={title}
            aria-label={title}
          >
            {icon}
          </button>
        ))}
        <WorkspaceSwitch label={zh ? "返回 Agent" : "Agents Window"} onClick={exit} />
      </div>
    </header>
  );
}
