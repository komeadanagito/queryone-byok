//! Gives the empty editor, keyboard shortcuts and search dialog the same navigation actions.
import { useEffect, useRef, useState } from "react";
import { Search, X, type LucideIcon } from "lucide-react";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { workspaceShortcut } from "~/lib/platform";
import { useRemoteStore } from "~/transport/store";
import { IdeFile } from "../IdeFile";

export type Finder = "everywhere" | "files" | "recent";
export type Action = { title: string; icon: LucideIcon; run: () => void; shortcut?: string };

function titles(zh: boolean) {
  return {
    everywhere: zh ? "随处搜索" : "Search Everywhere",
    files: zh ? "转到文件" : "Go to File",
    recent: zh ? "最近的文件" : "Recent Files",
  };
}

export function Welcome({
  zh,
  find,
  project,
}: {
  zh: boolean;
  find: (mode: Finder) => void;
  project: () => void;
}) {
  const text = titles(zh);
  const shortcuts = [
    { label: text.everywhere, key: zh ? "双击 Shift" : "Double Shift", run: () => find("everywhere") },
    { label: text.files, key: workspaceShortcut("Shift+N"), run: () => find("files") },
    { label: text.recent, key: workspaceShortcut("E"), run: () => find("recent") },
    { label: zh ? "项目视图" : "Project", key: "Alt+1", run: project },
  ];
  return (
    <div className="ide-welcome">
      {shortcuts.map(({ label, key, run }) => (
        <button key={label} onClick={run}>
          {label}
          <kbd>{key}</kbd>
        </button>
      ))}
    </div>
  );
}

export function FileFinder({
  mode,
  recent,
  open,
  dismiss,
  actions,
  zh,
}: {
  mode: Finder;
  recent: string[];
  open: (file: string) => void;
  dismiss: () => void;
  actions: Action[];
  zh: boolean;
}) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<string[]>([]);
  const [pending, setPending] = useState(false);
  const [selected, setSelected] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const search = mode !== "recent" && !!needle;
  const title = titles(zh)[mode];

  useEffect(() => {
    if (!search) return;
    let live = true;
    const timer = setTimeout(async () => {
      const files = await useRemoteStore.getState().searchProjectFiles(query.trim());
      if (!live) return;
      setMatches(files.filter((file) => file.kind !== "directory").map((file) => file.path));
      setPending(false);
      setSelected(0);
    }, 120);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [query, search]);
  const paths = search ? matches : recent.filter((path) => path.toLowerCase().includes(needle));
  const tools =
    mode === "everywhere" ? actions.filter((action) => action.title.toLowerCase().includes(needle)) : [];
  const total = paths.length + tools.length;
  useEffect(() => {
    list.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [selected, total]);
  function choose(index: number) {
    const path = paths[index];
    const action = tools[index - paths.length];
    if (!path && !action) return;
    dismiss();
    if (path) open(path);
    else action?.run();
  }
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) dismiss();
      }}
    >
      <DialogPopup aria-label={title} className="ide-finder" initialFocus={input} finalFocus={false}>
        <div className="flex items-center gap-2 border-b px-3 py-2.5">
          <Search size={17} />
          <input
            ref={input}
            type="search"
            aria-label={title}
            placeholder={title}
            className="min-w-0 flex-1 bg-transparent outline-none"
            value={query}
            onChange={(e) => {
              const value = e.target.value;
              setQuery(value);
              setSelected(0);
              if (value.trim().toLowerCase() !== needle) {
                setMatches([]);
                setPending(mode !== "recent" && !!value.trim());
              }
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Enter") {
                e.preventDefault();
                choose(selected);
              }
              if ((e.key === "ArrowDown" || e.key === "ArrowUp") && total) {
                e.preventDefault();
                setSelected((selected + (e.key === "ArrowDown" ? 1 : -1) + total) % total);
              }
            }}
          />
          <button onClick={dismiss} aria-label={zh ? "关闭" : "Close"}>
            <X size={16} />
          </button>
        </div>
        <div ref={list} role="listbox" aria-label={title} className="max-h-[48vh] overflow-y-auto p-1.5">
          {paths.map((file, i) => (
            <button key={file} role="option" aria-selected={selected === i} onClick={() => choose(i)}>
              <IdeFile path={file} />
              <span className="truncate">{file.split("/").at(-1)}</span>
              <small className="truncate">{file.slice(0, file.lastIndexOf("/") + 1)}</small>
            </button>
          ))}
          {tools.map(({ title, icon: Icon, shortcut }, i) => (
            <button
              key={title}
              role="option"
              aria-selected={selected === i + paths.length}
              onClick={() => choose(i + paths.length)}
            >
              <Icon size={15} />
              {title}
              <small className="ml-auto">{shortcut}</small>
            </button>
          ))}
          {!total && (
            <p className="py-6 text-center text-muted-foreground">
              {pending
                ? zh
                  ? "正在搜索…"
                  : "Searching…"
                : !needle
                  ? zh
                    ? "还没有最近打开的文件"
                    : "No recent files"
                  : zh
                    ? "没有匹配项"
                    : "No matches"}
            </p>
          )}
        </div>
      </DialogPopup>
    </Dialog>
  );
}
