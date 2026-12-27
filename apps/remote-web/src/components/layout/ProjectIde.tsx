//! Keeps project navigation and source tabs beside the active Agent conversation.
import { WorkspaceSwitch } from "./WorkspaceSwitch";
import { Divider } from "./Divider";
import { ProjectConversations } from "./ProjectConversations";
import { WorkspaceTools } from "./WorkspaceTools";
import { Suspense, useLayoutEffect, useEffect, useRef, useState } from "react";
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
import { Entries, Preview, preview } from "./Files";
import { TerminalPanel } from "./DesktopTerminal";

function Editor({
  initial,
  save,
  viewRef,
}: {
  viewRef: React.MutableRefObject<EditorView | null>;
  initial: string;
  save: (text: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const submit = useRef(save);
  submit.current = save;
  useEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: initial,
      extensions: [
        history(),
        lineNumbers(),
        highlightActiveLine(),
        EditorView.theme({
          "&": { height: "100%" },
          ".cm-scroller": { overflow: "auto" },
          ".cm-gutters": {
            background: "transparent",
            color: "inherit",
            opacity: "0.6",
          },
        }),
        keymap.of([
          {
            key: "Mod-s",
            run: (v) => {
              submit.current(v.state.doc.toString());
              return true;
            },
          },
          indentWithTab,
          ...defaultKeymap,
          ...historyKeymap,
        ]),
      ],
    });
    viewRef.current = view;
    view.focus();
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [initial, viewRef]);
  return <div className="min-h-0 flex-1 font-mono text-[13px]" ref={host} />;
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
  const viewRef = useRef<EditorView | null>(null);
  const [tabs, setTabs] = useState<string[]>([]);
  const [path, select] = useState("");
  const [tree, toggleTree] = useState(true);
  const [terminal, toggleTerminal] = useState(false);
  const [editing, edit] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const branch = useRemoteStore((s) => s.gitStatus?.branch);
  const name = workspaceTitle({ id: root });
  const native = isDesktopEmbed() && !!window.frameElement;
  const canLeave = () =>
    !busy &&
    (editing === undefined ||
      window.confirm(zh ? "放弃本次编辑？" : "Discard edits?"));
  function open(file: string) {
    window.dispatchEvent(new Event("ide-show-file"));
    if (file === path || !canLeave()) return;
    edit(undefined);
    setError("");
    if (file && !tabs.includes(file)) setTabs([...tabs, file]);
    select(file);
  }
  function close(file: string) {
    const remaining = tabs.filter((t) => t !== file);
    if (file === path) {
      if (!canLeave()) return;
      edit(undefined);
      setError("");
      select(remaining.at(-1) ?? "");
    }
    setTabs(remaining);
  }
  async function begin() {
    setBusy(true);
    try {
      const data = await preview(path);
      if (!data || data.truncated || data.contentType.startsWith("image/"))
        throw Error();
      const text = new TextDecoder("utf-8", {
        fatal: true,
        ignoreBOM: true,
      }).decode(Uint8Array.from(atob(data.bodyBase64), (c) => c.charCodeAt(0)));
      if (text.includes("\0")) throw Error();
      edit(text);
      setError("");
    } catch {
      setError(
        zh
          ? "仅可编辑完整的 UTF-8 文本"
          : "Only complete UTF-8 text can be edited",
      );
    } finally {
      setBusy(false);
    }
  }
  function save(text: string) {
    if (busy || editing === undefined) return;
    setBusy(true);
    if (editing.includes("\r\n")) text = text.replaceAll("\n", "\r\n");
    window.frameElement?.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: {
          action: "save",
          value: {
            root,
            path,
            original: editing,
            text,
            resolve: (ok: boolean) => {
              setBusy(false);
              if (!ok)
                return setError(
                  zh
                    ? "保存失败，请检查文件是否已更改或只读"
                    : "Save failed. Check for external changes or read-only files.",
                );
              setError("");
              edit(undefined);
              void useRemoteStore.getState().refreshGit();
            },
          },
        },
      }),
    );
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
          <aside data-files="" className="flex shrink-0 flex-col border-r bg-muted/25">
            <strong className="shrink-0 truncate px-3 py-2 uppercase">{name}</strong>
            <div className="min-h-0 overflow-auto px-1">
              <Entries directory="" nav={{path,select:open,zh}} />
            </div>
          </aside>
        )}
        <div className="relative flex min-w-0 flex-1 flex-col">
          {treeVisible && <Divider pane="files" label={zh ? "文件" : "Files"} />}
          {chatOpen && <Divider pane="chat" label={zh ? "对话栏" : "Chat"} />}
          <WorkspaceTools ide={{ files: tabs, path, open, close }} />
          <div className="flex min-h-0 flex-1 flex-col">
            {path ? (
              <>
                <div className="flex items-center gap-2 border-b px-3 py-2 text-muted-foreground">
                  <span className="flex-1 truncate" title={path}>
                    {path.replaceAll("/", "  ›  ")}
                  </span>
                  {native &&
                    (editing === undefined ? (
                      <button disabled={busy} onClick={begin}>
                        {zh ? "编辑" : "Edit"}
                      </button>
                    ) : (
                      <>
                        <button
                          disabled={busy}
                          onClick={() => {
                            if (canLeave()) {
                              edit(undefined);
                              setError("");
                            }
                          }}
                        >
                          {zh ? "取消" : "Cancel"}
                        </button>
                        <button
                          disabled={busy}
                          onClick={() =>
                            viewRef.current &&
                            save(viewRef.current.state.doc.toString())
                          }
                        >
                          {zh ? "保存" : "Save"}
                        </button>
                      </>
                    ))}
                </div>
                {error && (
                  <p role="alert" className="p-2 text-destructive">
                    {error}
                  </p>
                )}
                {editing === undefined ? (
                  <Preview key={path} path={path} zh={zh} />
                ) : (
                  <Editor viewRef={viewRef} initial={editing} save={save} />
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
            <div data-ide-terminal="" className="flex h-[35%] flex-col border-t">
              <Suspense fallback={null}><TerminalPanel workspace={root} zh={zh} active /></Suspense>
            </div>
          )}
        </div>
      </div>
      <footer className="flex h-6 shrink-0 items-center gap-2 border-t px-3 text-muted-foreground">
        <GitBranch size={12} />
        <span className="truncate">{branch || name}</span>
        <span className="ml-auto truncate">{path}</span>
      </footer>
    </section>
  );
}
