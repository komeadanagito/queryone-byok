//! Keeps project navigation and source tabs beside the active Agent conversation.
import { MarkdownDocument } from "./MarkdownDocument";
import { Eye, Code2 } from "lucide-react";
import { WorkspaceSwitch } from "./WorkspaceSwitch";
import { Divider } from "./Divider";
import { ProjectConversations } from "./ProjectConversations";
import { WorkspaceTools } from "./WorkspaceTools";
import {
  Suspense,
  useReducer,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  MessageSquare,
  PanelRight,
  Plus,
  FileCode2,
  GitBranch,
  PanelLeft,
  Terminal,
} from "lucide-react";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { workspaceTitle } from "~/lib/utils";
import { isDesktopEmbed } from "~/transport/link";
import { useRemoteStore } from "~/transport/store";
import { IdeExplorer } from "./IdeExplorer";
import { language } from "./IdeFile";
import { parser, syntax } from "./ideSyntax";
import { searchKeymap } from "@codemirror/search";
import { bracketMatching, foldGutter, foldKeymap } from "@codemirror/language";
import { Preview, preview } from "./Files";
import { TerminalPanel } from "./DesktopTerminal";

import { EditorState, type Text } from "@codemirror/state";

type Draft = {
  state: EditorState;
  saved: Text;
  original: string;
  busy: boolean;
  dirty: boolean;
  error: string;
  scroll: number;
  cursor?: () => void;
  save: () => void;
};

function createDraft(
  root: string,
  path: string,
  original: string,
  refresh: () => void,
  grammar: Awaited<ReturnType<typeof parser>>,
): Draft {
  function save() {
    if (draft.busy || !draft.dirty) return;
    const snapshot = draft.state.doc;
    const text = snapshot
      .toString()
      .replaceAll("\n", draft.original.includes("\r\n") ? "\r\n" : "\n");
    draft.busy = true;
    refresh();
    window.frameElement?.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: {
          action: "save",
          value: {
            root,
            path,
            original: draft.original,
            text,
            resolve(ok: boolean, reason?: string) {
              draft.busy = false;
              draft.error = ok ? "" : reason || "unknown";
              if (ok) {
                draft.original = text;
                draft.saved = snapshot;
                draft.dirty = !draft.state.doc.eq(snapshot);
                void useRemoteStore.getState().refreshGit();
              }
              refresh();
            },
          },
        },
      }),
    );
  }
  const state = EditorState.create({
    doc: original,
    extensions: [
      EditorView.updateListener.of((update) => {
        draft.state = update.state;
        if (update.selectionSet || update.docChanged) draft.cursor?.();
        if (!update.docChanged) return;
        const dirty = !update.state.doc.eq(draft.saved);
        if (dirty !== draft.dirty) {
          draft.dirty = dirty;
          refresh();
        }
      }),
      grammar,
      syntax,
      bracketMatching(),
      history(),
      lineNumbers(),
      foldGutter(),
      highlightActiveLine(),
      highlightActiveLineGutter(),
      EditorView.theme({
        "&": { height: "100%" },
        ".cm-scroller": { overflow: "auto" },
        ".cm-gutters": {
          background: "transparent",
          color: "inherit",
          borderRight: "none",
        },
      }),
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            save();
            return true;
          },
        },
        indentWithTab,
        ...searchKeymap,
        ...foldKeymap,
        ...defaultKeymap,
        ...historyKeymap,
      ]),
    ],
  });
  const draft: Draft = {
    original,
    state,
    saved: state.doc,
    busy: false,
    dirty: false,
    error: "",
    save,
    scroll: 0,
  };
  return draft;
}

function Editor({ draft }: { draft: Draft }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const view = new EditorView({ parent: host.current!, state: draft.state });
    view.scrollDOM.scrollTop = draft.scroll;
    view.focus();
    return () => {
      draft.scroll = view.scrollDOM.scrollTop;
      view.destroy();
    };
  }, [draft]);
  return <div className="min-h-0 flex-1 font-mono text-[13px]" ref={host} />;
}

function CursorPosition({ draft }: { draft: Draft }) {
  const [, refresh] = useReducer((n) => n + 1, 0);
  useLayoutEffect(() => {
    draft.cursor = refresh;
    return () => {
      draft.cursor = undefined;
    };
  }, [draft]);
  const head = draft.state.selection.main.head;
  const line = draft.state.doc.lineAt(head);
  return (
    <span className="shrink-0 tabular-nums">
      Ln {line.number}, Col {head - line.from + 1}
    </span>
  );
}

export function ProjectIde({
  root,
  zh,
  exit,
}: {
  root: string;
  zh: boolean;
  exit: () => void;
}) {
  const documents = useRef(new Map<string, Draft | null>());
  const [, refresh] = useReducer((n) => n + 1, 0);
  const [tabs, setTabs] = useState<string[]>([]);
  const [path, select] = useState("");
  const [tree, toggleTree] = useState(true);
  const [terminal, toggleTerminal] = useState(false);
  const editing = documents.current.get(path);
  const [previewPath, setPreviewPath] = useState("");
  const rendered = previewPath === path;
  const label = rendered
    ? zh
      ? "显示源码"
      : "Show source"
    : zh
      ? "预览 Markdown"
      : "Preview Markdown";
  const toggle =
    editing && /\.(md|markdown)$/i.test(path) ? (
      <button
        className="absolute right-9 top-0 grid size-9 place-items-center border-b hover:bg-secondary"
        aria-label={label}
        title={label}
        aria-pressed={rendered}
        onClick={() => setPreviewPath(rendered ? "" : path)}
      >
        {rendered ? <Code2 size={16} /> : <Eye size={16} />}
      </button>
    ) : null;
  const branch = useRemoteStore((s) => s.gitStatus?.branch);
  const name = workspaceTitle({ id: root });
  const native = isDesktopEmbed() && !!window.frameElement;
  useEffect(() => {
    if (!native || !path || documents.current.has(path)) return;
    let cancelled = false;
    async function load() {
      let draft: Draft | null = null;
      try {
        const data = await preview(path);
        if (cancelled) return;
        if (data && !data.truncated && !data.contentType.startsWith("image/")) {
          const text = new TextDecoder("utf-8", {
            fatal: true,
            ignoreBOM: true,
          }).decode(
            Uint8Array.from(atob(data.bodyBase64), (c) => c.charCodeAt(0)),
          );
          if (!text.includes("\0"))
            draft = createDraft(
              root,
              path,
              text,
              refresh,
              await parser(path).catch(() => []),
            );
        }
      } catch {
        /* Non-UTF-8 files remain preview-only. */
      }
      if (cancelled) return;
      documents.current.set(path, draft);
      refresh();
    }
    void load();
    return () => {
      cancelled = true;
    };
  }, [native, path, root]);
  function canLeave(file?: string) {
    const drafts = file
      ? [documents.current.get(file)]
      : [...documents.current.values()];
    return (
      !drafts.some((d) => d?.busy) &&
      (!drafts.some((d) => d?.dirty) ||
        window.confirm(zh ? "放弃未保存的修改？" : "Discard unsaved edits?"))
    );
  }
  function open(file: string) {
    window.dispatchEvent(new Event("ide-show-file"));
    if (file.startsWith(root + "/")) file = file.slice(root.length + 1);
    if (file && !tabs.includes(file)) setTabs([...tabs, file]);
    select(file);
  }
  function close(file: string) {
    if (!canLeave(file)) return;
    if (file === previewPath) setPreviewPath("");
    documents.current.delete(file);
    const remaining = tabs.filter((t) => t !== file);
    if (file === path) select(remaining.at(-1) ?? "");
    setTabs(remaining);
  }
  const [narrow, setNarrow] = useState(false);
  useLayoutEffect(() => {
    const media = window.matchMedia("(width < 1024px)");
    const resize = () => setNarrow(media.matches);
    resize();
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  const [showList, setShowList] = useState(false);
  const [chatOpen, setChatOpen] = useState(true);

  const place = useRemoteStore((s) => s.place);
  const chats = useRemoteStore(
    (s) => s.overview?.workspaces.find((w) => w.id === root)?.chats,
  );
  const active =
    place?.kind === "session"
      ? chats?.find((c) => c.id === place.session)
      : undefined;
  const title = active?.label || (zh ? "新建对话" : "New Agent");
  const mac =
    native &&
    window.frameElement?.ownerDocument.documentElement.dataset.platform ===
      "macos";
  useLayoutEffect(() => {
    const host = window.frameElement;
    if (!native || !host) return;
    host.setAttribute("data-ide", "");
    const restore = () => host.removeAttribute("data-ide");
    window.addEventListener("pagehide", restore);
    return () => {
      window.removeEventListener("pagehide", restore);
      restore();
    };
  }, [native]);
  const treeVisible = tree && !(narrow && chatOpen && showList);
  const listToggle = (
    <button
      className="grid size-7 place-items-center rounded-md"
      aria-label={zh ? "项目对话" : "Project conversations"}
      title={zh ? "项目对话" : "Project conversations"}
      aria-expanded={showList}
      aria-controls="ide-project-conversations"
      onClick={() => setShowList(!showList)}
    >
      <PanelRight size={15} />
    </button>
  );
  return (
    <section
      data-project-ide=""
      data-chat={chatOpen}
      data-list={chatOpen && showList}
      className="flex min-w-0 flex-col border-r bg-card text-xs [&_button]:cursor-pointer [&_button:hover]:bg-secondary"
    >
      <header
        data-ide-toolbar=""
        className={`absolute inset-x-0 top-0 flex h-9 items-center gap-1 border-b bg-muted/30 px-2 ${native ? (mac ? "pl-20" : "pr-28") : ""}`}
      >
        <button
          onClick={() => {
            if (narrow && chatOpen && showList) setShowList(false);
            toggleTree(!treeVisible);
          }}
          aria-pressed={treeVisible}
          aria-label={zh ? "文件" : "Files"}
        >
          <PanelLeft size={15} />
        </button>
        <span
          className="pointer-events-none absolute left-1/2 max-w-[26%] -translate-x-1/2 truncate font-medium text-muted-foreground"
          title={name}
        >
          {name}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {native && (
            <button
              aria-label={zh ? "终端" : "Terminal"}
              aria-pressed={terminal}
              onClick={() => toggleTerminal(!terminal)}
            >
              <Terminal size={15} />
            </button>
          )}
          <button
            aria-label={zh ? "对话栏" : "Chat panel"}
            aria-pressed={chatOpen}
            onClick={() => setChatOpen(!chatOpen)}
          >
            <MessageSquare size={15} />
          </button>
          <WorkspaceSwitch
            label={zh ? "返回 Agent" : "Agents Window"}
            onClick={() => canLeave() && exit()}
          />
        </div>
      </header>
      {chatOpen && (
        <div
          data-chat-tabs=""
          className="absolute right-0 top-9 z-10 flex h-9 items-center border-b bg-card"
        >
          <div
            className="flex h-full min-w-0 flex-1 items-center gap-2 border-r px-3"
            title={title}
          >
            <MessageSquare size={14} className="shrink-0" />
            <span className="truncate">{title}</span>
          </div>
          <button
            aria-label={zh ? "新建对话" : "New Agent"}
            onClick={() => {
              useRemoteStore
                .getState()
                .startDraft(root, place?.agent ?? undefined);
            }}
          >
            <Plus size={15} />
          </button>
        </div>
      )}
      {chatOpen && showList && <ProjectConversations root={root} zh={zh} />}
      {chatOpen && (
        <div className="absolute top-9 right-0 z-20 grid size-9 place-items-center">
          {listToggle}
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        {treeVisible && (
          <IdeExplorer name={name} path={path} open={open} zh={zh} />
        )}
        <div className="relative flex min-w-0 flex-1 flex-col">
          {treeVisible && (
            <Divider pane="files" label={zh ? "文件" : "Files"} />
          )}
          {chatOpen && <Divider pane="chat" label={zh ? "对话栏" : "Chat"} />}
          <WorkspaceTools
            ide={{
              files: tabs,
              path,
              open,
              close,
              toggle,
              dirty: (file) => !!documents.current.get(file)?.dirty,
            }}
          />
          <div className="flex min-h-0 flex-1 flex-col">
            {path ? (
              <>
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
                {editing ? (
                  rendered ? (
                    <MarkdownDocument
                      doc={editing.state.doc}
                      save={editing.save}
                    />
                  ) : (
                    <Editor draft={editing} />
                  )
                ) : (
                  (!native || editing === null) && (
                    <Preview key={path} path={path} zh={zh} />
                  )
                )}
              </>
            ) : (
              <div className="m-auto flex flex-col items-center gap-3 text-muted-foreground">
                <FileCode2 size={36} strokeWidth={1.2} />
                {zh ? "从左侧选择文件" : "Select a file to open"}
              </div>
            )}
          </div>
          {terminal && TerminalPanel && (
            <div
              data-ide-terminal=""
              className="flex h-[35%] flex-col border-t"
            >
              <Suspense fallback={null}>
                <TerminalPanel workspace={root} zh={zh} active />
              </Suspense>
            </div>
          )}
        </div>
      </div>
      <footer className="flex h-6 shrink-0 items-center gap-3 border-t bg-muted/25 px-3 text-[11px] text-muted-foreground">
        <GitBranch size={12} />
        <span className="truncate">{branch || name}</span>
        <span className="ml-auto truncate" title={path}>
          {path}
        </span>
        {editing && (
          <>
            {!rendered && <CursorPosition draft={editing} />}
            <span>UTF-8</span>
            <span>{editing.original.includes("\r\n") ? "CRLF" : "LF"}</span>
            <span className="shrink-0">{language(path)}</span>
          </>
        )}
      </footer>
    </section>
  );
}
