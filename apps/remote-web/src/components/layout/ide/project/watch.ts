//! Reconciles Agent and filesystem writes while a local project is visible.
import { useEffect, useRef } from "react";
import type { Draft } from "../Editor";
import { launch, readText } from "./native";
import { updateFromDisk } from "./edits";
import { useRemoteStore } from "~/transport/store";

export function useProjectWatch(
  root: string,
  files: {
    drafts: Map<string, Draft | null>;
    epoch: number;
    manifests: number;
    watchError: string;
  },
  refresh: () => void,
) {
  const waiting = useRef(new Map<Draft, () => void>());
  // The filesystem notification for our own save may include a second write by Agent.
  // Wait for the acknowledgement to advance the saved revision before comparing.
  useEffect(() => {
    for (const [draft, read] of waiting.current) {
      if (draft.busy) continue;
      waiting.current.delete(draft);
      read();
    }
  });
  useEffect(() => {
    if (!root) return;
    let live = true;
    const pending = new WeakMap<Draft, number>();
    async function reconcile(path: string, draft: Draft) {
      if (!live || files.drafts.get(path) !== draft) return;
      if (draft.busy) {
        waiting.current.set(draft, () => void reconcile(path, draft));
        return;
      }
      const rev = (pending.get(draft) ?? 0) + 1;
      pending.set(draft, rev);
      const current = () => live && pending.get(draft) === rev && files.drafts.get(path) === draft;
      const original = draft.original;
      try {
        const disk = await readText(root, path);
        if (!current()) return;
        if (draft.original !== original || draft.busy) return void reconcile(path, draft);
        updateFromDisk(draft, disk);
      } catch (error) {
        if (current()) draft.error = String(error);
      }
      if (current()) refresh();
    }
    function check(paths: string[]) {
      const dirty = new Set(paths.map((p) => p.toLowerCase()));
      for (const [path, draft] of files.drafts) {
        if (draft && !draft.state.readOnly && (!paths.length || dirty.has(path.toLowerCase())))
          void reconcile(path, draft);
      }
    }
    const focus = () => check([]);
    window.addEventListener("focus", focus);
    const job = launch(root, { type: "watch" }, (event) => {
      if (!live || event.type !== "files") return;
      check(event.paths);
      if (event.manifests) files.manifests++;
      files.epoch++;
      refresh();
      void useRemoteStore.getState().refreshGit();
    });
    job.ready
      .then(() => {
        if (!live) return;
        files.watchError = "";
        check([]);
      })
      .catch((error) => {
        if (!live) return;
        files.watchError = String(error);
        refresh();
      });
    return () => {
      live = false;
      waiting.current.clear();
      job.dispose();
      window.removeEventListener("focus", focus);
    };
  }, [files, refresh, root]);
}
