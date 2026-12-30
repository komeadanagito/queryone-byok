//! Shares project search, edit previews and save-all between menus and keyboard shortcuts.
import { useCallback, useEffect, useState } from "react";
import { FileSearch, Replace, SaveAll } from "lucide-react";
import type { DocumentsModel } from "../useDocuments";
import type { Action } from "../Navigation";
import { PreviewEdits, type Preview } from "./PreviewEdits";
import { ProjectSearch } from "./ProjectSearch";

export function useProjectActions(root: string, docs: DocumentsModel, zh: boolean) {
  const [search, setSearch] = useState<"find" | "replace">();
  const [preview, setPreview] = useState<Preview>();
  const { local, saveAll } = docs;
  const dirty = [...docs.drafts.values()].some((d) => d?.dirty);
  const showPreview = useCallback((next: Preview) => {
    setSearch(undefined);
    setPreview(next);
  }, []);
  useEffect(() => {
    setSearch(undefined);
    setPreview(undefined);
  }, [root]);
  useEffect(() => {
    if (!local) return;
    function keys(e: KeyboardEvent) {
      if (
        !(e.ctrlKey || e.metaKey) ||
        !e.shiftKey ||
        e.altKey ||
        e.isComposing ||
        e.repeat ||
        document.querySelector("[role=dialog]") ||
        (e.target as Element)?.closest?.("main,.xterm,input,textarea,select")
      )
        return;
      const key = e.key.toLowerCase();
      if (key === "f") setSearch("find");
      else if (key === "r") setSearch("replace");
      else if (key === "s") void saveAll();
      else return;
      e.preventDefault();
      e.stopPropagation();
    }
    window.addEventListener("keydown", keys, true);
    return () => window.removeEventListener("keydown", keys, true);
  }, [local, saveAll]);

  const actions: Action[] = local
    ? [
        {
          title: zh ? "在项目中查找" : "Find in project",
          icon: FileSearch,
          shortcut: "Ctrl+Shift+F",
          run: () => setSearch("find"),
        },
        {
          title: zh ? "在项目中替换" : "Replace in project",
          icon: Replace,
          shortcut: "Ctrl+Shift+R",
          run: () => setSearch("replace"),
        },
        {
          title: zh ? "保存全部" : "Save all",
          icon: SaveAll,
          shortcut: "Ctrl+Shift+S",
          run: () => void saveAll(),
        },
      ]
    : [];

  return {
    actions,
    showPreview,
    status: local && (
      <>
        {dirty && (
          <button title="Ctrl+Shift+S" onClick={() => void saveAll()}>
            {zh ? "保存全部" : "Save all"}
          </button>
        )}
        {docs.watchError && (
          <span title={docs.watchError}>{zh ? "文件监听不可用" : "File watcher unavailable"}</span>
        )}
      </>
    ),
    dialogs: local && (
      <>
        {search && (
          <ProjectSearch
            root={root}
            docs={docs}
            zh={zh}
            replace={search === "replace"}
            close={() => setSearch(undefined)}
            preview={showPreview}
          />
        )}
        {preview && (
          <PreviewEdits
            preview={preview}
            zh={zh}
            apply={docs.apply}
            close={(applied) => {
              setPreview(undefined);
              preview.after?.(applied);
            }}
          />
        )}
      </>
    ),
  };
}
