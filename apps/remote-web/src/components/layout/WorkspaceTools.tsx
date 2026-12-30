//! Provides collapsible workspace actions and project file search on wide screens.
import { IdeFile } from "./IdeFile";
import type { FileChange } from "~/lib/protocol";
import type { OpenChange } from "../chat/ChangeCard";
import type { Action } from "./ide/Navigation";
import { WorktreeQuickPopover } from "./WorkspaceHeader";
import { Popover, PopoverTrigger } from "~/components/ui/popover";
import { MenuPopup } from "./ide/MenuPopup";
import { SourceEditor, revealCode } from "./sourceComments";
import { browserAddress } from "./browser";
import { CommentIndex, locateComment, type Note } from "../chat/ConversationComments";
import { DiffPanelBody } from "../diff/DiffPanel";
import { Counts } from "../diff/Review";
import { OpenTool, icons, type Tool } from "./OpenTool";
import {
  Ellipsis,
  FileCode2,
  Maximize,
  Minimize,
  ChevronsLeft,
  ChevronsRight,
  File,
  Diff,
  FolderGit2,
  LayoutTemplate,
  SquareTerminal,
  Globe,
  MessageCircle,
  MessagesSquare,
  X,
  History,
  Search,
  ArrowRightLeft,
} from "lucide-react";
import { Suspense, useEffect, useMemo, useState, useRef } from "react";
import { getCopy } from "~/lib/i18n";
import { projectAgents } from "~/lib/protocol";
import { isDesktopEmbed } from "~/transport/link";
import { workspaceTitle } from "~/lib/utils";
import { ArtifactsPanel, extractArtifacts } from "./ArtifactsPanel";
import { BrowserPanel } from "./BrowserPanel";
import { Files } from "./Files";
import { useWebTools } from "./WebTools";
import { useRemoteStore } from "~/transport/store";

import { SideWorkspace } from "./SideWorkspace";
import { TerminalPanel as DesktopTerminal } from "./DesktopTerminal";

type Instance = "terminal" | "browser";
type Panel = "files" | "artifacts" | "side" | `${Instance}:${number}`;
function isInstance(id: string): id is `${Instance}:${number}` {
  return id.startsWith("browser:") || id.startsWith("terminal:");
}

type EditorTabs = {
  actions: Action[];
  toggle: React.ReactNode;
  dirty: (file: string) => boolean;
  files: string[];
  path: string;
  open: OpenChange;
  close: (path: string) => void;
  save?: () => void;
  openTerminal?: () => void;
};

export function WorkspaceTools({ ide }: { ide?: EditorTabs } = {}) {
  const workspace = useRemoteStore((s) => s.place?.workspace);
  const place = useRemoteStore((s) => s.place);
  if (!place) return null;
  return (
    <>
      <Tools ide={ide} key={workspace} workspace={workspace ?? ""} session={place.kind === "session"} />
      <SourceEditor key={JSON.stringify(place)} zh={useRemoteStore.getState().locale.startsWith("zh")} />
    </>
  );
}

function Tools({ workspace, session, ide }: { ide?: EditorTabs; workspace: string; session: boolean }) {
  const overview = useRemoteStore((s) => s.overview);
  const copy = getCopy(useRemoteStore((s) => s.locale));
  const files = useRemoteStore((s) => s.gitStatus?.files);
  const checkpoints = useRemoteStore((s) => s.checkpoints);
  const diffOpen = useRemoteStore((s) => s.diffPanelOpen);
  const diffTab = useRemoteStore((s) => s.diffTab);
  const [wideTools, setExpanded] = useState(true);
  const [reviews, setReviews] = useState(false);
  const expanded = !!ide || (wideTools && !diffOpen);
  const [menu, setMenu] = useState(false);
  const [panel, setPanel] = useState<Panel | null>(null);
  const [width, setWidth] = useState<number>();
  const drag = useRef<{ x: number; width: number } | null>(null);
  const [large, setLarge] = useState(false);
  const counters = useRef({ browser: 0, terminal: 0 });
  const recent = useRef<Partial<Record<Instance, Panel>>>({});
  const addresses = useRef(new Map<string, { url: string; selector?: string }>());
  const [path, selectFile] = useState("");
  const strip = useRef<HTMLDivElement>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [sideStarted, setSideStarted] = useState(false);
  const local = !!workspace && !workspace.startsWith("ssh://");
  const TerminalPanel = DesktopTerminal;
  const desktop = TerminalPanel !== null && typeof window !== "undefined" && isDesktopEmbed();
  const store = useRemoteStore.getState();
  const { zh } = copy;
  const web = useWebTools(zh);
  const online = useRemoteStore((s) => s.online);
  const running = useRemoteStore((s) => s.chat?.running);
  const place = useRemoteStore((s) => s.place);
  const rows = useRemoteStore((s) => s.rows);
  const artifactCount = useMemo(() => extractArtifacts(rows).length, [rows]);
  useEffect(() => {
    if (!online || !local || !expanded || (running && !ide) || diffOpen) return;
    let current = true;
    void useRemoteStore
      .getState()
      .sendCommand({ type: "git_status" })
      .then((reply) => {
        if (current && reply.type === "git_status") useRemoteStore.setState({ gitStatus: reply.status });
      });
    return () => {
      current = false;
    };
  }, [online, local, expanded, running, diffOpen, place, !!ide]);
  const labels = {
    changes: zh ? "更改" : "Changes",
    artifacts: copy.artifacts.tab,
    terminal: zh ? "终端" : "Terminal",
    files: zh ? "文件" : "Files",
    browser: zh ? "浏览器" : "Browser",

    side: zh ? "侧边对话" : "Side chat",
  };
  const open = (next: Panel, value = "") => {
    if (next === "files") setFilter(value);
    if (isInstance(next)) recent.current[next.split(":")[0] as Instance] = next;
    store.setDiffPanelOpen(false);
    setPanel(next);
    setExpanded(false);
    if (next === "side") setSideStarted(true);
  };
  const instance = (kind: Instance, fresh = false, url?: string, selector?: string) => {
    const previous = recent.current[kind];
    if (!fresh && previous && tabs.includes(previous)) return open(previous);
    const id: Panel = `${kind}:${++counters.current[kind]}`;
    if (url) addresses.current.set(id, { url, selector });
    open(id);
  };
  const diff = (tab: "changes" | "checkpoints") => {
    setPanel(null);
    setExpanded(false);
    store.setDiffTab(tab);
    store.setDiffPanelOpen(!(diffOpen && diffTab === tab));
  };
  const action = (
    Icon: typeof File,
    title: string,
    run: () => void,
    active = false,
    stats = false,
    badge?: number,
    shortcut?: string,
  ) => (
    <button
      type="button"
      aria-label={title}
      title={title}
      onClick={() => {
        if (ide) setMenu(false);
        run();
      }}
      data-active={active}
      className="flex h-8 w-full shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2 text-left transition-colors hover:bg-secondary hover:text-foreground data-[active=true]:bg-secondary data-[active=true]:text-foreground"
    >
      <Icon className="size-4 shrink-0" strokeWidth={1.7} />
      {expanded && <span className="truncate">{title}</span>}
      {shortcut && <kbd className="ml-auto text-xs text-muted-foreground">{shortcut}</kbd>}
      {expanded && stats && !!files?.length && <Counts files={files} />}
      {expanded && badge !== undefined && badge > 0 && (
        <span className="ml-auto rounded-full bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground tabular-nums">
          {badge}
        </span>
      )}
    </button>
  );
  const name = workspaceTitle({ id: workspace });
  const visible = diffOpen ? null : panel;
  const active = diffOpen ? "changes" : visible;
  const current = active === "files" && path ? "file:" + path : active;
  useEffect(() => {
    if (current)
      setTabs((before) =>
        before.includes(current)
          ? before
          : [...before.filter((t) => t !== "files" || current.indexOf("file:") !== 0), current],
      );
  }, [current]);
  useEffect(() => {
    const list = strip.current;
    if (!list || (!current && !ide?.path)) return;
    const reveal = () =>
      list.querySelector('[data-current="true"]')?.scrollIntoView({ block: "nearest", inline: "nearest" });
    reveal();
    const observer = new ResizeObserver(reveal);
    observer.observe(list);
    return () => observer.disconnect();
  }, [current, tabs, ide?.path]);
  function closeTab(id: string) {
    if (id.startsWith("editor:")) return ide?.close(id.slice(7));
    setTabs((before) => before.filter((t) => t !== id));
    addresses.current.delete(id);
    if (isInstance(id)) {
      const kind = id.split(":")[0] as Instance;
      if (recent.current[kind] === id) {
        recent.current[kind] = tabs.filter((t) => t !== id && t.startsWith(kind + ":")).at(-1) as Panel | undefined;
      }
    }
    if (path && id === "file:" + path) selectFile("");
    if (current === id) {
      setLarge(false);
      setPanel(null);
      store.setDiffPanelOpen(false);
      setExpanded(true);
    }
  }
  useEffect(() => {
    if (!ide) return;
    const active = current || (ide.path && "editor:" + ide.path);
    if (!active) return;
    function shortcut(e: KeyboardEvent) {
      if (e.defaultPrevented || e.repeat || e.isComposing || e.altKey || e.shiftKey || !(e.ctrlKey || e.metaKey)) return;
      if (document.querySelector('[role="dialog"]') || (e.target instanceof Element && e.target.closest("main, .xterm, textarea, input, select"))) return;
      const key = e.key.toLowerCase();
      if (key === "w") closeTab(active);
      else if (key === "s" && !current) ide?.save?.();
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  const tab = (id: string, editorFile?: string) => {
    const file = editorFile ?? (id.startsWith("file:") ? id.slice(5) : "");
    const selected = editorFile ? !current && ide?.path === editorFile : current === id;
    const dirty = editorFile && ide?.dirty(editorFile);
    const kind = file ? "files" : (id.split(":")[0] as Tool);
    const Icon = editorFile ? FileCode2 : icons[kind];
    const number = isInstance(id) ? Number(id.split(":")[1]) : 1;
    const title = file.split(/[\\/]/).pop() || labels[kind] + (number > 1 ? " " + number : "");
    return (
      <div
        key={id}
        className={ide
          ? "flex shrink-0 items-center text-[13px]"
          : "group/tab flex min-w-0 shrink-0 items-center rounded-md hover:bg-secondary data-[current=true]:bg-foreground/[.07]"}
        data-current={selected}
        data-dirty={dirty || undefined}
        onAuxClick={ide ? e => {
          if (e.button !== 1) return;
          e.preventDefault();
          closeTab(id);
        } : undefined}
      >
        <button
          role="tab"
          aria-label={title}
          aria-description={dirty ? (zh ? "未保存" : "Unsaved") : undefined}
          aria-selected={selected}
          title={file || title}
          className={ide ? "flex h-full items-center gap-2" : "flex min-w-0 cursor-pointer items-center gap-1.5 px-2 py-1 text-left"}
          onClick={() => {
            if (editorFile) return ide?.open(editorFile);
            if (file) selectFile(file);
            if (isInstance(id)) open(id);
            else choose(kind, kind === "files" ? filter : undefined);
          }}
        >
          {editorFile ? <IdeFile path={editorFile}/> : <Icon className="shrink-0" size={14} />}
          <span className="max-w-32 truncate">{title}</span>
        </button>
        <button
          aria-label={(zh ? "关闭 " : "Close ") + title}
          className={ide ? "rounded p-0.5 hover:bg-muted" : "ml-auto cursor-pointer p-1 opacity-0 group-hover/tab:opacity-80 focus:opacity-100"}
          onClick={() => closeTab(id)}
        >
          <X size={12} />
        </button>
      </div>
    );
  };
  const choose = (tool: Tool, value?: string) => {
    if (tool === "terminal" && ide?.openTerminal) return ide.openTerminal();
    if (tool === "terminal" || tool === "browser") return instance(tool, true, value);
    if (tool === "changes") {
      if (!diffOpen) diff("changes");
      else store.setDiffTab("changes");
    } else open(tool, value);
  };
  useEffect(() => {
    let cancel: (() => void) | undefined;
    function jump(e: Event) {
      cancel?.();
      const source = (e as CustomEvent<Note>).detail.source;
      if (!source) return;
      const missing = () => store.toast(zh ? "无法定位原文" : "Source unavailable", "error");
      if (source.kind === "web") {
        const url = browserAddress(source.path);
        if (!desktop || !url) return missing();
        return instance("browser", true, url, source.selector);
      }
      if (source.kind === "file") {
        if (!local) return missing();
        open("files");
        selectFile(source.path);
      } else {
        choose("changes");
        void store.loadGitDiff(source.path);
      }
      cancel = revealCode(source, missing);
    }
    function follow(e: Event) {
      const {file,url,line,change} = (e as CustomEvent<{file?:string;url?:string;line?:number;change?:FileChange}>).detail;
      if (url && desktop && browserAddress(url)) return instance("browser", true, url);
      if (file !== undefined && local) {
        e.preventDefault();
        if (ide && file) return ide.open(file, line, change);
        open("files");
        selectFile(file);
      }
    }
    function openArtifacts() {
      open("artifacts");
    }
    const revealFile = () => {
      setPanel(null);
      store.setDiffPanelOpen(false);
    };
    if (ide) window.addEventListener("ide-show-file", revealFile);
    window.addEventListener("workspace-link", follow);
    window.addEventListener("workspace-open-artifacts", openArtifacts);
    window.addEventListener(locateComment, jump);
    return () => {
      cancel?.();
      window.removeEventListener("ide-show-file", revealFile);
      window.removeEventListener("workspace-link", follow);
      window.removeEventListener("workspace-open-artifacts", openArtifacts);
      window.removeEventListener(locateComment, jump);
    };
  }, [place, zh, ide?.open]);
  const actions = (
    <>
        {ide?.actions.map(({icon,title,run,shortcut})=><div key={title}>{action(icon,title,run,false,false,undefined,shortcut)}</div>)}
        {!!ide?.actions.length && <div className="my-1.5 border-t border-border/60" />}
        {expanded && session && <CommentIndex zh={zh} open={reviews} toggle={() => setReviews(!reviews)} />}
        {!ide && expanded && tabs.length > 0 && (
          <div role="tablist" className="mb-3 flex max-h-52 flex-col overflow-y-auto border-b pb-2">
            <span className="px-2 py-1 text-xs text-muted-foreground">
              {zh ? "已打开的标签页" : "Open tabs"}
            </span>
            {tabs.map((id) => tab(id))}
          </div>
        )}
        {local && action(File, labels.files, () => open("files"), visible === "files")}
        {local &&
          action(
            Diff,
            zh ? "更改" : "Changes",
            () => diff("changes"),
            diffOpen && diffTab === "changes",
            true,
          )}
        {action(
          LayoutTemplate,
          labels.artifacts,
          () => open("artifacts"),
          visible === "artifacts",
          false,
          artifactCount,
        )}
        {local &&
          desktop && (!ide || ide.openTerminal) &&
          action(
            SquareTerminal,
            zh ? "终端" : "Terminal",
            ide?.openTerminal ?? (() => instance("terminal")),
            visible?.startsWith("terminal:"),
          )}
        {local &&
          desktop &&
          action(Globe, labels.browser, () => instance("browser"), visible?.startsWith("browser:"))}

        {local && desktop && action(MessageCircle, labels.side, () => open("side"), visible === "side")}
        {!desktop && web.actions.map(({ icon, label, run }) => (
          <div key={label}>{action(icon, label, run)}</div>
        ))}
        {web.dialog}
        <div className="my-1.5 border-t border-border/60" />
        {local &&
          action(FolderGit2, copy.workbench.worktrees, () => {
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("workspace-open-worktrees"));
            }
          })}
        {local &&
          checkpoints.length > 0 &&
          action(History, copy.diff.checkpointsTab, () => diff("checkpoints"))}
        {!expanded &&
          session &&
          action(MessagesSquare, zh ? "评论" : "Comments", () => {
            setReviews(true);
            setPanel(null);
            store.setDiffPanelOpen(false);
            setExpanded(true);
          })}
        {action(Search, copy.find.open, () => store.setThreadFindOpen(true))}
        {local &&
          session &&
          projectAgents(overview, workspace).length > 1 &&
          action(ArrowRightLeft, copy.handoff.title, () => store.setHandoffOpen(true))}
    </>
  );
  return (
    <aside
      className={ide ? "contents" : `min-h-0 shrink-0 md:flex md:max-w-[max(320px,calc(100%-300px))] ${
        visible === "files" || visible === "artifacts"
          ? "flex max-md:fixed! max-md:inset-0 max-md:z-40 max-md:w-full! max-md:bg-card max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)]"
          : "hidden"
      }`}
      style={
        !ide && active && !large
          ? { position: "relative", width: width ?? "min(calc(43vw + 40px),800px)" }
          : undefined
      }
    >
      {!ide && active && !large && (
        <div
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label={zh ? "调整面板宽度" : "Resize panel"}
          className="absolute inset-y-0 -left-1 z-20 w-2 touch-none cursor-col-resize select-none after:absolute after:inset-y-0 after:left-[3px] after:w-[3px] hover:after:bg-blue-500/60 focus-visible:after:bg-blue-500 active:after:bg-blue-500"
          onDoubleClick={() => setWidth(undefined)}
          onKeyDown={(e) => {
            if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
            e.preventDefault();
            setWidth(
              Math.max(320, e.currentTarget.parentElement!.offsetWidth + (e.key === "ArrowLeft" ? 24 : -24)),
            );
          }}
          onPointerDown={(e) => {
            if (e.button !== 0) return;
            drag.current = { x: e.clientX, width: e.currentTarget.parentElement!.offsetWidth };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag.current || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const limit = e.currentTarget.parentElement!.parentElement!.clientWidth - 300;
            setWidth(Math.max(320, Math.min(limit, drag.current.width + drag.current.x - e.clientX)));
          }}
          onLostPointerCapture={() => {
            drag.current = null;
          }}
        />
      )}
      {ide && (
        <>
          {!current && ide.toggle}
          <div
            ref={strip}
            role="tablist"
            className="ide-tabs"
            style={{ marginRight: !current && ide.toggle ? 80 : 40 }}
            onWheel={e => {
              if (!e.deltaX && !e.ctrlKey && !e.shiftKey) e.currentTarget.scrollLeft += e.deltaY;
            }}
          >
            {ide.files.map(file => tab("editor:" + file, file))}
            {tabs.map(id => tab(id))}
          </div>
        </>
      )}
      {(local || visible === "artifacts") && (
        <section
          className={
            active
              ? ide ? "absolute inset-x-0 top-[var(--ide-strip)] bottom-0 z-10 flex min-h-0 flex-col overflow-hidden bg-card" : "flex min-h-0 flex-col overflow-hidden border-l bg-card " +
                (large ? "absolute inset-0 z-40" : "min-w-0 flex-1")
              : "hidden"
          }
        >
          {!ide && <div className="flex h-11 shrink-0 items-center gap-1 border-b bg-muted/40 px-2 text-[13px] font-medium">
            <div
              ref={strip}
              role="tablist"
              className="flex min-w-0 gap-1 overflow-x-auto [scrollbar-width:none]"
            >
              {tabs.map((id) => tab(id))}
            </div>
            <OpenTool tabs={tabs} zh={zh} desktop={desktop} labels={labels} choose={choose} />
            <button
              className="ml-auto hidden cursor-pointer rounded-md p-1.5 hover:bg-secondary md:block"
              aria-label={large ? (zh ? "还原" : "Restore") : zh ? "放大" : "Expand panel"}
              onClick={() => setLarge(!large)}
            >
              {large ? <Minimize size={15} /> : <Maximize size={15} />}
            </button>
            <button
              className="cursor-pointer rounded-md p-1.5 hover:bg-secondary max-md:ml-auto max-md:p-3"
              aria-label={zh ? "关闭面板" : "Close panel"}
              onClick={() => {
                setPanel(null);
                setLarge(false);
                store.setDiffPanelOpen(false);
                setExpanded(true);
              }}
            >
              <X size={15} />
            </button>
          </div>}
          {diffOpen && <DiffPanelBody desktop />}
          {(tabs.some((t) => t === "files" || t.startsWith("file:")) || visible === "files") && (
            <div className={visible === "files" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <Files nav={{ zh, path, select: selectFile }} initial={filter} root={workspace} />
            </div>
          )}
          {(tabs.includes("artifacts") || visible === "artifacts") && (
            <div className={visible === "artifacts" ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
              <ArtifactsPanel zh={zh} />
            </div>
          )}
          {desktop &&
            tabs.filter(isInstance).map((id) => (
              <div key={id} className={visible === id ? "flex min-h-0 flex-1 flex-col" : "hidden"}>
                {id.startsWith("browser:") ? (
                  <BrowserPanel zh={zh} request={addresses.current.get(id)} />
                ) : (
                  <Suspense fallback={<span className="p-2 text-xs">{labels.terminal}…</span>}>
                    <TerminalPanel workspace={workspace} zh={zh} active={visible === id}
                      onHide={() => setPanel(null)} onClose={() => closeTab(id)} />
                  </Suspense>
                )}
              </div>
            ))}
          {sideStarted && (
            <SideWorkspace key={workspace} project={workspace} visible={visible === "side"} />
          )}
        </section>
      )}
      {ide ? <>
        <div className="invisible absolute right-0 top-0"><WorktreeQuickPopover branchLabel={null} disabled={!online}/></div>
        <Popover open={menu} onOpenChange={setMenu}>
          <PopoverTrigger aria-label={zh?"工作区工具":"Workspace tools"} className="ide-icon ide-more"><Ellipsis size={17}/></PopoverTrigger>
          <MenuPopup align="end" className="ide-actions-menu max-h-[75vh] w-60 overflow-y-auto p-1 text-[13px]">{actions}</MenuPopup>
        </Popover>
      </> : (
      <div
        data-expanded={expanded} className={`workspace-rail max-md:hidden! mt-2 flex shrink-0 max-h-full flex-col self-start p-1 text-[13px] text-foreground/80 ${expanded ? "w-52" : "w-[40px]"}`}
      >
        <div className="flex shrink-0 items-center justify-end text-muted-foreground">
          {expanded && (
            <span className="min-w-0 flex-1 truncate pl-2 text-xs" title={workspace}>
              {zh ? "工作位置：" : "Workspace · "}
              {name}
            </span>
          )}
          <div className="w-8 shrink-0">
            {action(
              expanded ? ChevronsRight : ChevronsLeft,
              expanded ? (zh ? "收起工具栏" : "Collapse tools") : zh ? "展开工具栏" : "Expand tools",
              () => {
                if (!expanded) {
                  setPanel(null);
                  store.setDiffPanelOpen(false);
                }
                setExpanded(!expanded);
              },
            )}
          </div>
        </div>
        {actions}
      </div>)}
    </aside>
  );
}
