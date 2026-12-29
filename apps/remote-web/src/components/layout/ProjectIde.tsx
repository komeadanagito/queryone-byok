//! Composes the project tool windows, source editor and optional Agent panes inside one desktop frame.
import { Suspense, useEffect, useLayoutEffect, useState } from "react";
import {
  ChevronRight,
  Code2,
  Eye,
  Folder,
  GitCommitHorizontal,
  GitPullRequest,
  MessageSquare,
  MessageSquareText,
  Plus,
} from "lucide-react";
import { workspaceTitle } from "~/lib/utils";
import { isDesktopEmbed } from "~/transport/link";
import { useRemoteStore } from "~/transport/store";
import { Divider } from "./Divider";
import { Preview } from "./Files";
import { IdeExplorer } from "./IdeExplorer";
import { IdeFile, language } from "./IdeFile";
import { MarkdownDocument } from "./MarkdownDocument";
import { ProjectConversations } from "./ProjectConversations";
import { TerminalPanel } from "./DesktopTerminal";
import { WorkspaceTools } from "./WorkspaceTools";
import { CommitPanel } from "./ide/CommitPanel";
import { CursorPosition, Editor } from "./ide/Editor";
import { FileFinder, Welcome, type Finder } from "./ide/Navigation";
import { PullRequests } from "./ide/PullRequests";
import { Toolbar } from "./ide/Toolbar";
import { projectPath } from "./ide/changes";
import { useDocuments } from "./ide/useDocuments";
import "./ide/ide.css";

type Panel = "project" | "commit" | "pulls";

export function ProjectIde({ root, zh, exit }: { root: string; zh: boolean; exit: () => void }) {
  const embedded = isDesktopEmbed() && !!window.frameElement;
  const native = embedded && !!window.frameElement?.hasAttribute("data-native-tools");
  const place = useRemoteStore((s) => s.place);
  const workspace = useRemoteStore((s) => s.overview?.workspaces.find((w) => w.id === root));
  const status = useRemoteStore((s) => s.gitStatus);
  const name = workspaceTitle(workspace ?? { id: root });
  const active = place?.kind === "session" ? workspace?.chats.find((c) => c.id === place.session) : undefined;
  const newChatLabel = zh ? "新建对话" : "New Agent";
  const listLabel = zh ? "项目对话" : "Project conversations";
  const title = active?.label || newChatLabel;
  const [panel, setPanel] = useState<Panel | null>("project");
  const [finder, find] = useState<Finder>();
  const [terminal, setTerminal] = useState<"closed" | "open" | "hidden">("closed");
  const toggleTerminal = () => setTerminal((value) => (value === "open" ? "hidden" : "open"));
  const [chat, setChat] = useState(false);
  const [list, setList] = useState(false);
  const [width, setWidth] = useState(1280);
  const { path, tabs, editing, rendered, togglePreview, dirty, recent, open, close, canLeave, entries } =
    useDocuments(root, native, zh);
  const changedPath = status?.files.find((file) => projectPath(root, status.root, file.path) === path)?.path;
  const visible = chat && width < (list ? 1280 : 1024) ? null : panel;
  const hide = () => setPanel(null);
  function toggle(next: Panel) {
    if (chat && width < 1024) setChat(false);
    if (chat && width < 1280) setList(false);
    setPanel(visible === next ? null : next);
  }
  const tools = [
    { id: "project", title: zh ? "项目" : "Project", icon: Folder, shortcut: "Alt+1" },
    { id: "commit", title: zh ? "提交" : "Commit", icon: GitCommitHorizontal, shortcut: "Alt+0" },
    { id: "pulls", title: zh ? "拉取请求" : "Pull Requests", icon: GitPullRequest },
  ] as const;

  useLayoutEffect(() => {
    const resize = () => setWidth(window.innerWidth);
    resize();
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  useLayoutEffect(() => {
    const host = window.frameElement;
    if (!embedded || !host) return;
    host.setAttribute("data-ide", "");
    const restore = () => host.removeAttribute("data-ide");
    window.addEventListener("pagehide", restore);
    return () => {
      window.removeEventListener("pagehide", restore);
      restore();
    };
  }, [embedded]);

  useEffect(() => {
    const showChat = () => setChat(true);
    window.addEventListener("ide-reveal-chat", showChat);
    return () => window.removeEventListener("ide-reveal-chat", showChat);
  }, []);

  useEffect(() => {
    let lastShift = -Infinity;
    function keyboard(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.repeat ||
        e.isComposing ||
        finder ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const target = e.target instanceof Element ? e.target : null;
      if (e.altKey && e.key === "F12" && native && !target?.closest("main")) {
        toggleTerminal();
        e.preventDefault();
        return;
      }
      if (target?.closest("main, .xterm, textarea, input, select")) return;
      const key = e.key.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (key === "shift" && !mod && !e.altKey) {
        if (e.timeStamp - lastShift < 400) find("everywhere");
        lastShift = e.timeStamp;
        return;
      }
      lastShift = -Infinity;
      if (mod && e.shiftKey && key === "n") find("files");
      else if (mod && !e.shiftKey && key === "e") find("recent");
      else if (e.altKey && key === "1") toggle("project");
      else if (e.altKey && key === "0") toggle("commit");
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", keyboard);
    return () => window.removeEventListener("keydown", keyboard);
  });

  const label = rendered ? (zh ? "显示源码" : "Show source") : zh ? "预览 Markdown" : "Preview Markdown";
  const previewButton =
    editing && /\.(md|markdown)$/i.test(path) ? (
      <button
        className="ide-icon ide-md"
        aria-label={label}
        title={label}
        aria-pressed={rendered}
        onClick={togglePreview}
      >
        {rendered ? <Code2 size={16} /> : <Eye size={16} />}
      </button>
    ) : null;
  return (
    <section data-project-ide="" data-chat={chat} data-list={chat && list}>
      <Toolbar
        name={name}
        root={root}
        zh={zh}
        native={native}
        terminal={terminal === "open"}
        chat={chat}
        toggleTerminal={toggleTerminal}
        toggleChat={() => setChat(!chat)}
        search={() => find("everywhere")}
        exit={() => {
          if (canLeave()) exit();
        }}
      />
      {chat && (
        <div data-chat-tabs="">
          <MessageSquare size={15} className="shrink-0" />
          <span className="mr-auto truncate" title={title}>
            {title}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <button
              className="ide-icon"
              title={newChatLabel}
              aria-label={newChatLabel}
              onClick={() => useRemoteStore.getState().startDraft(root, place?.agent ?? undefined)}
            >
              <Plus size={18} strokeWidth={1.8} aria-hidden />
            </button>
            <button
              className="ide-icon"
              title={listLabel}
              aria-label={listLabel}
              aria-pressed={list}
              aria-controls={list ? "ide-project-conversations" : undefined}
              onClick={() => setList((open) => !open)}
            >
              <MessageSquareText size={18} strokeWidth={1.8} aria-hidden />
            </button>
          </div>
        </div>
      )}
      {chat && list && <ProjectConversations root={root} zh={zh} />}
      <nav className="ide-rail" aria-label={zh ? "工具窗口" : "Tool windows"}>
        {tools.map(({ id, title, icon: Icon }) => (
          <button
            key={id}
            className="ide-icon"
            aria-label={title}
            title={title}
            aria-pressed={visible === id}
            onClick={() => toggle(id)}
          >
            <Icon size={19} strokeWidth={1.75} />
          </button>
        ))}
      </nav>
      <div className="relative flex min-w-0 flex-1 flex-col">
        {chat && <Divider pane="chat" label={zh ? "对话栏" : "Chat"} />}
        <div className="flex min-h-0 flex-1">
          <aside data-files="" key={root} hidden={!visible}>
            <div hidden={visible !== "project"}>
              <IdeExplorer
                entries={entries}
                name={name}
                root={root}
                path={path}
                open={open}
                zh={zh}
                hide={hide}
                find={() => find("files")}
                native={native}
              />
            </div>
            <div hidden={visible !== "commit"}>
              <CommitPanel root={root} zh={zh} hide={hide} open={open} dirty={dirty} />
            </div>
            {visible === "pulls" && <PullRequests name={name} zh={zh} hide={hide} native={native} />}
          </aside>
          <div className="ide-workbench" data-empty={!path}>
            {visible && <Divider pane="files" label={zh ? "工具窗口" : "Tool windows"} />}
            <WorkspaceTools
              ide={{
                files: tabs,
                path,
                open,
                close,
                save: editing?.save,
                toggle: previewButton,
                dirty,
                openTerminal: native ? () => setTerminal("open") : undefined,
              }}
            />
            <div className="flex min-h-0 flex-1 flex-col">
              {editing?.error && (
                <p role="alert" className="p-2 text-destructive">
                  {editing.error.includes("changed on disk")
                    ? zh
                      ? "磁盘文件已更改，未覆盖，编辑内容已保留"
                      : "File changed on disk. Your edits are retained."
                    : zh
                      ? "保存失败，编辑内容已保留"
                      : "Save failed. Your edits are retained."}{" "}
                  {editing.error}
                </p>
              )}
              {!path ? (
                <Welcome zh={zh} find={find} project={() => toggle("project")} />
              ) : editing ? (
                rendered ? (
                  <MarkdownDocument doc={editing.state.doc} save={editing.save} />
                ) : (
                  <Editor draft={editing} changedPath={changedPath} />
                )
              ) : editing === null ? (
                <Preview key={path} path={path} zh={zh} />
              ) : (
                <p role="status" className="m-auto text-muted-foreground">
                  {zh ? "正在打开…" : "Opening…"}
                </p>
              )}
            </div>
          </div>
        </div>
        {terminal !== "closed" && TerminalPanel && (
          <div data-ide-terminal="" hidden={terminal === "hidden"}>
            <Divider pane="terminal" label={zh ? "调整终端高度" : "Resize terminal"} />
            <Suspense fallback={null}>
              <TerminalPanel
                key={root}
                workspace={root}
                zh={zh}
                active={terminal === "open"}
                onHide={() => setTerminal("hidden")}
                onClose={() => setTerminal("closed")}
              />
            </Suspense>
          </div>
        )}
      </div>
      <footer className="ide-status">
        <div className="ide-breadcrumbs" title={path || root}>
          <Folder size={13} />
          {name}
          {path &&
            path.split("/").map((part, i, parts) => (
              <span key={i}>
                <ChevronRight size={12} />
                {i === parts.length - 1 ? <IdeFile path={path} /> : <Folder size={13} />}
                {part}
              </span>
            ))}
        </div>
        {editing && (
          <>
            {editing.state.readOnly && <span>{zh ? "只读" : "Read-only"}</span>}
            {!rendered && <CursorPosition draft={editing} />}
            <span>{editing.original.includes("\r\n") ? "CRLF" : "LF"}</span>
            <span>UTF-8</span>
            <span>
              {editing.indent === "\t"
                ? "Tab"
                : zh
                  ? editing.indent.length + " 个空格"
                  : editing.indent.length + " spaces"}
            </span>
            <span>{language(path)}</span>
          </>
        )}
      </footer>
      {finder && (
        <FileFinder
          mode={finder}
          zh={zh}
          recent={recent}
          open={open}
          dismiss={() => find(undefined)}
          actions={tools.map((tool) => ({ ...tool, run: () => toggle(tool.id) }))}
        />
      )}
    </section>
  );
}
