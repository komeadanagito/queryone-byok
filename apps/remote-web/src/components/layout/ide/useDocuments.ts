//! Keeps open tabs, recent files and unsaved editor states scoped to the project until IDE exit.
import { useCallback, useEffect, useLayoutEffect, useReducer, useState } from "react";
import { EditorView } from "@codemirror/view";
import type { Text } from "@codemirror/state";
import type { FileChange } from "~/lib/protocol";
import { chatDiffBase } from "./project/chatDiff";
import { useProjectWatch } from "./project/watch";
import { SessionState } from "./project/session";
import { applyEdits, prepareEdits, changeDraft, type Edit, type Patch } from "./project/edits";
import { localTools, readText } from "./project/native";
import { type Location, offset, rangeAt } from "./project/positions";
import { loadDraft, type Draft } from "./Editor";
import { relativePath } from "./changes";
import { includesPath, replacePath } from "./entryPaths";

class Documents {
  tabs: string[] = [];
  recent: string[] = [];
  path = "";
  preview = "";
  drafts = new Map<string, Draft | null>();
  epoch = 0;
  manifests = 0;
  watchError = "";
  target?: Location & { change?: FileChange };
  session?: SessionState;
  private markerTimer?: ReturnType<typeof setTimeout>;
  restore(root: string) {
    this.session = new SessionState(root);
    this.path = this.session.active;
    this.tabs = [...this.session.previous.keys()];
    this.recent = this.session.recent;
  }
  remember = () => {
    clearTimeout(this.markerTimer);
    this.session?.remember(this.path, this.tabs, this.recent, this.drafts);
  };
  scheduleMarker = () => {
    clearTimeout(this.markerTimer);
    this.markerTimer = setTimeout(this.remember, 180);
  };
}

export function useDocuments(root: string, native: boolean, zh: boolean) {
  const [projects] = useState(() => new Map<string, Documents>());
  const [, refresh] = useReducer((n) => n + 1, 0);
  const local = native && localTools(root);
  const files = projects.get(root) ?? new Documents();
  if (!projects.has(root)) projects.set(root, files);
  const { path, drafts } = files;
  const editing = drafts.get(path);
  const [comparison, setComparison] = useState<{ doc: Text; original: Text }>();
  useProjectWatch(local ? root : "", files, refresh);
  useLayoutEffect(() => {
    if (!local) return;
    // React can render the replacement IDE before it tears down the old one.
    // The previous layout cleanup flushes its final cursor before this read.
    if (!files.session) {
      files.restore(root);
      refresh();
    }
    window.addEventListener("pagehide", files.remember);
    return () => {
      files.remember();
      window.removeEventListener("pagehide", files.remember);
    };
  }, [files, local, root]);
  useEffect(() => {
    if (!local) return;
    files.remember();
    if (editing) {
      editing.remember = files.scheduleMarker;
      return () => {
        editing.remember = undefined;
      };
    }
  }, [files, files.tabs, editing, local, path]);
  useLayoutEffect(() => {
    const target = files.target;
    if (!editing || !editing.view || !target || target.path !== path || !target.range) return;
    files.target = undefined;
    const doc = editing.state.doc;
    if (target.change && !editing.dirty && !editing.review && editing.conflict === undefined) {
      const original = chatDiffBase(doc, target.change);
      if (original) setComparison({ doc, original });
    }
    const anchor = offset(doc, target.range.start);
    changeDraft(editing, {
      selection: { anchor, head: offset(doc, target.range.end) },
      effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    });
    editing.view.focus();
  });
  useEffect(() => {
    if (!path || drafts.has(path)) return;
    let live = true;
    const writable = native && !/^(?:[a-z]:\/|\/)/i.test(path);
    void loadDraft(root, path, refresh, zh, writable)
      .catch(() => null)
      .then((draft) => {
        if (!live) return;
        if (drafts.has(path) || !files.tabs.includes(path)) return;
        if (draft && local) files.session?.restore(draft);
        drafts.set(path, draft);
        refresh();
      });
    return () => {
      live = false;
    };
  }, [drafts, files, local, native, path, root, zh]);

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
    (input: string, line?: number, change?: FileChange) => {
      const file = input.replaceAll("\\", "/");
      const next = relativePath(root, file) ?? file;
      if (!next) return;
      setComparison(undefined);
      if (files.target?.path !== next) files.target = undefined;
      if (line !== undefined) {
        files.preview = "";
        files.target = {path: next, range: rangeAt(line - 1, 0), change};
      }
      window.dispatchEvent(new Event("ide-show-file"));
      if (files.path === next) document.querySelector<HTMLElement>(".ide-editor .cm-content")?.focus();
      if (!files.tabs.includes(next)) files.tabs = [...files.tabs, next];
      files.recent = [next, ...files.recent.filter((t) => t !== next)].slice(0, 50);
      files.path = next;
      refresh();
    },
    [root, files],
  );

  const go = useCallback(
    (location: Location) => {
      files.target = location;
      files.preview = "";
      open(location.path);
    },
    [files, open],
  );

  const prepare = useCallback(
    (edits: Edit[], signal?: AbortSignal) =>
      prepareEdits(
        edits,
        async (file) =>
          drafts.has(file) ? (drafts.get(file) ?? null) : loadDraft(root, file, refresh, zh, native),
        signal,
        zh,
      ),
    [drafts, root, zh, native],
  );

  const apply = useCallback(
    async (patches: Patch[]) => {
      for (const { path, draft } of patches) {
        if ((await readText(root, path)) !== draft.original) throw new Error(path);
      }
      for (const { path, draft } of patches) {
        if (drafts.has(path) && drafts.get(path) !== draft) throw new Error(path);
      }
      applyEdits(patches);
      for (const { path, draft } of patches) {
        drafts.set(path, draft);
        if (!files.tabs.includes(path)) files.tabs = [...files.tabs, path];
      }
      if (patches.length) {
        const first = patches.find((p) => p.path === files.path) ?? patches[0];
        go({ path: first.path, range: first.edits[0]?.range });
      }
      refresh();
    },
    [drafts, root, files, go],
  );

  const saveAll = useCallback(async () => {
    for (const draft of drafts.values()) {
      if (draft && !(await draft.save())) {
        open(draft.path);
        return false;
      }
    }
    return true;
  }, [drafts, open]);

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
    entries: { state: entryState, change: changeEntry, epoch: files.epoch },
    comparison: comparison && editing?.state.doc === comparison.doc ? comparison.original : undefined,
    closeComparison: () => setComparison(undefined),
    local,
    go,
    prepare,
    apply,
    saveAll,
    drafts,
    refresh,
    watchError: files.watchError,
    manifests: files.manifests,
    path,
    tabs: files.tabs,
    recent: files.recent.filter((file) => file !== path),
    editing,
    rendered: files.preview === path,
    dirty: (file: string) => !!drafts.get(file)?.dirty,
    togglePreview,
    open,
    close,
    canLeave,
  };
}

export type DocumentsModel = ReturnType<typeof useDocuments>;
