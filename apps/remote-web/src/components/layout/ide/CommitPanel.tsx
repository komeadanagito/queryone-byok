//! Commits only checked Git changes and keeps the message available after a failed attempt.
import { useEffect, useRef, useState } from "react";
import { ChevronRight, ChevronsDownUp, ChevronsUpDown, FileDiff, RefreshCw } from "lucide-react";
import { useRemoteStore } from "~/transport/store";
import { IdeFile } from "../IdeFile";
import { ToolButton, ToolHeader } from "./ToolHeader";
import { projectPath } from "./changes";

export function CommitPanel({
  root,
  zh,
  hide,
  open,
  dirty,
}: {
  root: string;
  zh: boolean;
  hide: () => void;
  open: (path: string) => void;
  dirty: (path: string) => boolean;
}) {
  const status = useRemoteStore((s) => s.gitStatus);
  const loading = useRemoteStore((s) => s.loadingGit);
  const refresh = useRemoteStore((s) => s.refreshGit);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [checked, setChecked] = useState<string[]>([]);
  const [active, setActive] = useState("");
  const toggleAll = useRef<HTMLInputElement>(null);
  const files = status?.files;
  const changes = files ?? [];
  const available = changes.filter((file) => file.status !== "U");
  const selected = new Set(checked);
  const paths = available.filter((file) => selected.has(file.path)).map((file) => file.path);
  const unsaved = paths
    .map((path) => projectPath(root, status?.root, path))
    .find((path) => path && dirty(path));
  const ready = !busy && !unsaved && !!message.trim() && paths.length > 0;
  const target = changes.find((file) => file.path === active)?.path || paths[0] || changes[0]?.path;

  useEffect(() => {
    if (!files) return;
    const current = new Set(files.map((file) => file.path));
    setChecked((previous) => previous.filter((path) => current.has(path)));
  }, [files]);
  useEffect(() => {
    if (toggleAll.current)
      toggleAll.current.indeterminate = paths.length > 0 && paths.length < available.length;
  }, [paths.length, available.length]);

  async function submit(push: boolean) {
    if (!ready) return;
    setBusy(true);
    try {
      if (await useRemoteStore.getState().commitGit(message, push, paths)) {
        setMessage("");
        setChecked([]);
      }
    } finally {
      setBusy(false);
    }
  }
  function diff(path?: string) {
    if (!path) return;
    const store = useRemoteStore.getState();
    store.setDiffTab("changes");
    store.setDiffPanelOpen(true);
    void store.loadGitDiff(path);
  }
  const count = zh
    ? changes.length + " 个文件"
    : changes.length + (changes.length === 1 ? " file" : " files");
  return (
    <>
      <ToolHeader title={zh ? "提交" : "Commit"} zh={zh} hide={hide} />
      <div className="ide-change-actions">
        <ToolButton
          title={zh ? "刷新更改" : "Refresh changes"}
          icon={RefreshCw}
          run={() => void refresh()}
          disabled={loading || busy}
        />
        <ToolButton
          title={zh ? "显示差异" : "Show diff"}
          icon={FileDiff}
          run={() => diff(target)}
          disabled={!target}
        />
        <ToolButton
          title={expanded ? (zh ? "全部折叠" : "Collapse all") : zh ? "全部展开" : "Expand all"}
          icon={expanded ? ChevronsDownUp : ChevronsUpDown}
          run={() => setExpanded(!expanded)}
        />
      </div>
      <div className="ide-changes">
        {changes.length ? (
          <>
            <div className="ide-change-group">
              <button
                aria-expanded={expanded}
                onClick={() => setExpanded(!expanded)}
                aria-label={zh ? "更改" : "Changes"}
              >
                <ChevronRight size={13} className={expanded ? "rotate-90" : ""} />
              </button>
              <input
                ref={toggleAll}
                type="checkbox"
                aria-label={zh ? "全选更改" : "Select all changes"}
                checked={paths.length > 0 && paths.length === available.length}
                disabled={busy || !available.length}
                onChange={(e) => setChecked(e.target.checked ? available.map((f) => f.path) : [])}
              />
              <button onClick={() => setExpanded(!expanded)}>
                <b>{zh ? "更改" : "Changes"}</b> <small>{count}</small>
              </button>
            </div>
            {expanded &&
              changes.map((file) => {
                const path = file.path;
                const local = projectPath(root, status?.root, path);
                return (
                  <div className="ide-change" key={path} data-selected={active === path}>
                    <input
                      type="checkbox"
                      aria-label={path}
                      disabled={busy || file.status === "U"}
                      checked={selected.has(path)}
                      onChange={(e) =>
                        setChecked(e.target.checked ? [...checked, path] : checked.filter((p) => p !== path))
                      }
                    />
                    <button
                      className="min-w-0 flex-1"
                      title={path}
                      onClick={() => {
                        setActive(path);
                        if (local && file.status !== "D") open(local);
                        else diff(path);
                      }}
                    >
                      <IdeFile path={path} />
                      <span data-status={file.status} className="truncate">
                        {path.split("/").at(-1)}
                      </span>
                      <small className="truncate">{path.slice(0, path.lastIndexOf("/") + 1)}</small>
                    </button>
                  </div>
                );
              })}
          </>
        ) : (
          <div className="ide-empty">
            {!status || loading
              ? zh
                ? "正在刷新…"
                : "Refreshing…"
              : status.isRepo
                ? zh
                  ? "没有本地更改"
                  : "No local changes"
                : zh
                  ? "当前项目不是 Git 仓库"
                  : "This project is not a Git repository"}
          </div>
        )}
      </div>
      <div className="ide-commit">
        {unsaved && (
          <button className="ide-unsaved" title={unsaved} onClick={() => open(unsaved)}>
            {zh ? "请先保存 " : "Save before committing · "}
            {unsaved}
          </button>
        )}
        <textarea
          placeholder={zh ? "提交消息" : "Commit message"}
          aria-label={zh ? "提交消息" : "Commit message"}
          value={message}
          disabled={busy}
          onChange={(e) => setMessage(e.target.value)}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
              e.preventDefault();
              void submit(e.shiftKey);
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <button disabled={!ready} onClick={() => void submit(false)}>
            {zh ? "提交" : "Commit"}
          </button>
          <button disabled={!ready} onClick={() => void submit(true)}>
            {zh ? "提交并推送" : "Commit and Push"}
          </button>
          {!!paths.length && (
            <small className="ml-auto tabular-nums">
              {paths.length}/{changes.length}
            </small>
          )}
        </div>
      </div>
    </>
  );
}
