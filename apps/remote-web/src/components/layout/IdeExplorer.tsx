//! Filters the project tree and exposes changed files in the same editor.
import { useMemo, useState } from "react";
import { Files, Search, GitBranch, ChevronRight } from "lucide-react";
import { useRemoteStore } from "~/transport/store";
import { Entries } from "./Files";
import { IdeFile } from "./IdeFile";
export function IdeExplorer({
  name,
  path,
  open,
  zh,
}: {
  name: string;
  path: string;
  open: (file: string) => void;
  zh: boolean;
}) {
  const [mode, setMode] = useState(0);
  const [query, setQuery] = useState("");
  const [collapsed, collapse] = useState(false);
  const changes = useRemoteStore((s) => s.gitStatus?.files);
  const modified = useMemo(() => {
    const result = new Set<string>();
    for (const file of changes ?? []) {
      let key = file.path;
      while (key) {
        result.add(key);
        const i = key.lastIndexOf("/");
        if (i < 0) break;
        key = key.slice(0, i);
      }
    }
    return result;
  }, [changes]);
  const labels = zh ? ["文件", "搜索", "变更"] : ["Files", "Search", "Changes"];
  return (
    <aside
      data-files=""
      className="flex shrink-0 flex-col border-r bg-muted/30"
    >
      <div className="flex h-9 shrink-0 items-center justify-center gap-1 text-muted-foreground">
        {[Files, Search, GitBranch].map((Icon, i) => (
          <button
            key={i}
            title={labels[i]}
            aria-label={labels[i]}
            aria-pressed={mode === i}
            onClick={() => {
              setMode(i);
              collapse(false);
            }}
            className="grid size-7 place-items-center rounded-md aria-pressed:bg-foreground/10 aria-pressed:text-foreground"
          >
            <Icon size={15} />
          </button>
        ))}
      </div>
      {mode === 1 && (
        <input
          autoFocus
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={zh ? "搜索文件名" : "Find file"}
          className="mx-2 mb-1 rounded border bg-card px-2 py-1"
        />
      )}
      <button
        className="flex h-6 shrink-0 items-center gap-1 px-2 text-[11px] font-semibold tracking-wide uppercase"
        aria-expanded={!collapsed}
        onClick={() => collapse(!collapsed)}
      >
        <ChevronRight size={12} className={collapsed ? "" : "rotate-90"} />
        <span className="truncate">{name}</span>
      </button>
      <div hidden={collapsed} className="min-h-0 overflow-auto text-[13px]">
        <div hidden={mode !== 0}>
          <Entries directory="" nav={{ path, select: open, zh, modified }} />
        </div>
        {mode === 1 && query.trim() && (
          <Entries
            directory=""
            query={query.trim()}
            nav={{ path, select: open, zh, modified }}
          />
        )}
        {mode === 2 &&
          (changes?.length ? (
            changes.map((file) => (
              <button
                key={file.path}
                title={file.path}
                aria-current={file.path === path}
                className="flex w-full items-center gap-2 px-3 aria-current:bg-foreground/10"
                onClick={() => open(file.path)}
              >
                <IdeFile path={file.path} />
                <span className="truncate">{file.path}</span>
                <span className="ml-auto text-xs">{file.status}</span>
              </button>
            ))
          ) : (
            <p className="p-3 text-muted-foreground">
              {zh ? "暂无变更" : "No changes"}
            </p>
          ))}
      </div>
    </aside>
  );
}
