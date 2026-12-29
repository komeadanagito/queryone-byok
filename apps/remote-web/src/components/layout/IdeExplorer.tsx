//! Navigates the workspace tree while retaining expanded folders across tool window switches.
import { useCallback, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  Crosshair,
  Folder,
  RefreshCw,
  Search,
} from "lucide-react";
import { useRemoteStore } from "~/transport/store";
import { Popover, PopoverOption, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { Entries } from "./Files";
import { ToolButton, ToolHeader } from "./ide/ToolHeader";
import { projectPath } from "./ide/changes";
import { EntryDialog, InlineEntry, NewEntry } from "./ide/EntryDialog";
import { TreeMenu } from "./ide/TreeMenu";
import { parentOf, replacePath, type EntryAction } from "./ide/entryPaths";
import type { useDocuments } from "./ide/useDocuments";

type CreateAction = Extract<EntryAction, { folder: string }>;
type ExistingEntryAction = Extract<EntryAction, { path: string }>;

export function IdeExplorer({
  name,
  entries,
  root,
  path,
  open,
  zh,
  hide,
  find,
  native,
}: {
  name: string;
  entries: ReturnType<typeof useDocuments>["entries"];
  root: string;
  path: string;
  open: (file: string) => void;
  zh: boolean;
  hide: () => void;
  find: () => void;
  native: boolean;
}) {
  const [action, setAction] = useState<ExistingEntryAction>();
  const [creating, setCreating] = useState<CreateAction>();
  const [createError, setCreateError] = useState("");
  const [createBusy, setCreateBusy] = useState(false);
  const [folder, setFolder] = useState("");
  const [expanded, setExpanded] = useState(new Set([""]));
  const [epoch, setEpoch] = useState(0);
  const [menu, setMenu] = useState(false);
  const [focusPath, setFocusPath] = useState<string>();
  const status = useRemoteStore((s) => s.gitStatus);
  const modified = useMemo(() => {
    const result = new Map<string, string>();
    for (const file of status?.files ?? []) {
      let key = projectPath(root, status?.root, file.path);
      while (key) {
        result.set(key, file.path.endsWith(key) ? file.status : "M");
        const i = key.lastIndexOf("/");
        if (i < 0) break;
        key = key.slice(0, i);
      }
    }
    return result;
  }, [root, status]);
  function toggle(folder: string) {
    const next = new Set(expanded);
    if (!next.delete(folder)) next.add(folder);
    else if (creating?.folder === folder) {
      setCreating(undefined);
      setCreateError("");
    }
    setExpanded(next);
  }
  const reveal = useCallback((element: HTMLButtonElement | null) => {
    if (!element) return;
    element.focus({ preventScroll: true });
    element.scrollIntoView({ block: "nearest" });
    setFocusPath(undefined);
  }, []);
  function locate() {
    if (!path) return;
    setFocusPath(path);
    const next = new Set(expanded);
    next.add("");
    const dirs = path.split("/");
    dirs.pop();
    for (let i = 1; i <= dirs.length; i++) next.add(dirs.slice(0, i).join("/"));
    setExpanded(next);
  }
  function refresh() {
    setEpoch((n) => n + 1);
    void useRemoteStore.getState().refreshGit();
  }
  function start(next: EntryAction) {
    setCreateError("");
    setCreateBusy(false);
    if ("folder" in next) {
      setAction(undefined);
      setCreating(next);
    } else {
      setCreating(undefined);
      setAction(next);
    }
  }
  function changed(next: string, directory: boolean, source?: EntryAction) {
    setAction(undefined);
    setCreating(undefined);
    const entryAction = source ?? action;
    if (!entryAction || useRemoteStore.getState().place?.workspace !== root) return;
    if ("folder" in entryAction) {
      const folders = new Set(expanded).add("").add(entryAction.folder);
      if (directory) {
        folders.add(next);
        setFocusPath(next);
      } else open(next);
      setExpanded(folders);
    } else {
      const move = (file: string) => replacePath(file, entryAction.path, next);
      setExpanded(new Set([...expanded].map(move)));
      setFolder(next ? move(folder) : parentOf(entryAction.path));
      if (next) setFocusPath(next);
    }
    refresh();
  }
  function create(name: string) {
    if (!creating || createBusy) return;
    const next = name.trim();
    const invalid = zh ? "请输入有效的单个文件或文件夹名称" : "Enter one valid file or folder name";
    const duplicate = zh ? "该名称已存在" : "An entry with this name already exists";
    if (!next || /[\\/:]/.test(next) || [".", "..", ".git"].includes(next.toLowerCase())) {
      setCreateError(invalid);
      return;
    }
    const destination = creating.folder ? creating.folder + "/" + next : next;
    if (entries.state(destination).open) {
      setCreateError(duplicate);
      return;
    }
    const host = window.frameElement;
    if (!host) return;
    setCreateBusy(true);
    const directory = creating.kind === "directory";
    const resolve = (ok: boolean, reason = "") => {
      setCreateBusy(false);
      if (!ok) {
        if (reason.includes("already exists")) setCreateError(duplicate);
        else if (reason.includes("invalid project entry name")) setCreateError(invalid);
        else
          setCreateError(
            zh
              ? (directory ? "新建文件夹" : "新建文件") + "失败，请检查名称和目录权限"
              : "Could not create this entry. Check the name and permissions.",
          );
        return;
      }
      changed(destination, directory, creating);
    };
    host.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: { action: "create", value: { root, folder: creating.folder, name: next, directory, resolve } },
      }),
    );
  }
  const title = (
    <Popover open={menu} onOpenChange={setMenu}>
      <PopoverTrigger className="flex items-center gap-1" aria-label={zh ? "项目操作" : "Project actions"}>
        {zh ? "项目" : "Project"}
        <ChevronDown size={13} />
      </PopoverTrigger>
      <PopoverPopup className="w-48">
        <PopoverOption
          label={zh ? "打开项目…" : "Open Project…"}
          onClick={() => {
            setMenu(false);
            useRemoteStore.getState().setAddProjectOpen(true);
          }}
        />
        <PopoverOption
          label={zh ? "转到文件" : "Go to File"}
          onClick={() => {
            setMenu(false);
            find();
          }}
        />
        <PopoverOption
          label={zh ? "刷新项目" : "Refresh project"}
          onClick={() => {
            setMenu(false);
            refresh();
          }}
        />
      </PopoverPopup>
    </Popover>
  );
  return (
    <>
      <ToolHeader title={title} zh={zh} hide={hide}>
        {native && <NewEntry zh={zh} folder={folder} start={start} />}
        <ToolButton icon={Search} title={zh ? "转到文件" : "Go to File"} run={find} />
        <ToolButton
          icon={Crosshair}
          title={zh ? "定位当前文件" : "Select opened file"}
          run={locate}
          disabled={!path}
        />
        <ToolButton
          icon={ChevronsDownUp}
          title={zh ? "全部折叠" : "Collapse all"}
          run={() => {
            setExpanded(new Set());
            setFolder("");
            setCreating(undefined);
            setCreateError("");
          }}
        />
        <ToolButton icon={RefreshCw} title={zh ? "刷新项目" : "Refresh project"} run={refresh} />
      </ToolHeader>
      <TreeMenu root={root} native={native} zh={zh} selectFolder={setFolder} start={start}>
        {(context) => (
          <div>
            <button
              data-entry=""
              data-context={context === ""}
              title={root}
              aria-expanded={expanded.has("")}
              onClick={() => toggle("")}
            >
              <ChevronRight size={13} className={expanded.has("") ? "rotate-90" : ""} />
              <Folder size={16} />
              <b>{name}</b>
              <small>{root}</small>
            </button>
            {expanded.has("") && (
              <div className="ide-children">
                <Entries
                  directory=""
                  nav={{
                    path,
                    select: open,
                    zh,
                    tree: {
                      modified,
                      expanded,
                      toggle,
                      reveal,
                      focusPath,
                      context,
                      epoch,
                      create: creating
                        ? {
                            folder: creating.folder,
                            node: (
                              <InlineEntry
                                kind={creating.kind}
                                folder={creating.folder}
                                zh={zh}
                                busy={createBusy}
                                error={createError}
                                submit={create}
                                resetError={() => setCreateError("")}
                                cancel={() => {
                                  setCreating(undefined);
                                  setCreateError("");
                                }}
                              />
                            ),
                          }
                        : undefined,
                    },
                  }}
                />
              </div>
            )}
          </div>
        )}
      </TreeMenu>
      {action && (
        <EntryDialog
          root={root}
          action={action}
          entries={entries}
          zh={zh}
          dismiss={() => {
            if ("path" in action) setFocusPath(action.path);
            setAction(undefined);
          }}
          changed={changed}
        />
      )}
    </>
  );
}
