//! Keeps open tabs, recent files and unsaved editor states scoped to the project until IDE exit.
import { useCallback, useEffect, useReducer, useState } from "react";
import { loadDraft, type Draft } from "./Editor";
import { relativePath } from "./changes";
import { includesPath, replacePath } from "./entryPaths";

class Documents {
  tabs: string[] = [];
  recent: string[] = [];
  path = "";
  preview = "";
  drafts = new Map<string, Draft | null>();
}

export function useDocuments(root: string, native: boolean, zh: boolean) {
  const [projects] = useState(() => new Map<string, Documents>());
  const [, refresh] = useReducer((n) => n + 1, 0);
  const files = projects.get(root) ?? new Documents();
  if (!projects.has(root)) projects.set(root, files);
  const { path, drafts } = files;
  useEffect(() => {
    if (!path || drafts.has(path)) return;
    let live = true;
    const writable = native && !/^(?:[a-z]:\/|\/)/i.test(path);
    void loadDraft(root, path, refresh, zh, writable)
      .catch(() => null)
      .then((draft) => {
        if (!live) return;
        drafts.set(path, draft);
        refresh();
      });
    return () => {
      live = false;
    };
  }, [drafts, native, path, root, zh]);

  function canLeave(file?: string) {
    const editors = file
      ? [drafts.get(file)]
      : Array.from(projects.values()).flatMap((project) => [...project.drafts.values()]);
    if (editors.some((d) => d?.busy)) return false;
    return (
      !editors.some((d) => d?.dirty) || window.confirm(zh ? "放弃未保存的修改？" : "Discard unsaved edits?")
    );
  }

  const open = useCallback(
    (input: string) => {
      const file = input.replaceAll("\\", "/");
      const next = relativePath(root, file) ?? file;
      if (!next) return;
      window.dispatchEvent(new Event("ide-show-file"));
      if (files.path === next) document.querySelector<HTMLElement>(".ide-editor .cm-content")?.focus();
      if (!files.tabs.includes(next)) files.tabs = [...files.tabs, next];
      files.recent = [next, ...files.recent.filter((t) => t !== next)].slice(0, 50);
      files.path = next;
      refresh();
    },
    [root, files],
  );

  function close(file: string) {
    if (!canLeave(file)) return;
    if (file === files.preview) files.preview = "";
    drafts.delete(file);
    files.tabs = files.tabs.filter((t) => t !== file);
    if (file === files.path)
      files.path = files.recent.find((t) => files.tabs.includes(t)) ?? files.tabs.at(-1) ?? "";
    refresh();
  }
  function togglePreview() {
    files.preview = files.preview === path ? "" : path;
    refresh();
  }
  function entryState(path: string) {
    const affected = files.tabs.filter((file) => includesPath(path, file));
    return {
      open: affected.length > 0,
      busy: affected.some((file) => drafts.get(file)?.busy),
      dirty: affected.some((file) => drafts.get(file)?.dirty),
    };
  }
  function changeEntry(from: string, to: string) {
    const move = (file: string) => replacePath(file, from, to);
    for (const [file, draft] of [...drafts]) {
      if (!includesPath(from, file)) continue;
      drafts.delete(file);
      const next = move(file);
      if (next) {
        if (draft) draft.path = next;
        drafts.set(next, draft);
      }
    }
    files.tabs = files.tabs.map(move).filter(Boolean);
    files.recent = [...new Set(files.recent.map(move).filter(Boolean))];
    files.preview = move(files.preview);
    if (!/\.(md|markdown)$/i.test(files.preview)) files.preview = "";
    files.path =
      move(files.path) || files.recent.find((file) => files.tabs.includes(file)) || files.tabs.at(-1) || "";
    refresh();
  }
  return {
    entries: { state: entryState, change: changeEntry },
    path,
    tabs: files.tabs,
    recent: files.recent.filter((file) => file !== path),
    editing: drafts.get(path),
    rendered: files.preview === path,
    dirty: (file: string) => !!drafts.get(file)?.dirty,
    togglePreview,
    open,
    close,
    canLeave,
  };
}
