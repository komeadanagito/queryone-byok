//! Persists only tab names and reading positions, scoped to the local project.
import type { Draft } from "../Editor";
import { changeDraft } from "./edits";

interface Marker {
  path: string;
  head: number;
  top: number;
  left: number;
}
interface Session {
  active: string;
  tabs: Marker[];
  recent: string[];
}

const valid = (p: unknown): p is string =>
  typeof p === "string" &&
  !!p &&
  p.split("/").every((part) => part && part !== ".." && part !== "." && !/[\\:\0]/.test(part));
const key = (root: string) => "ide.tabs:" + root;

export class SessionState {
  readonly previous = new Map<string, Marker>();
  active = "";
  recent: string[] = [];
  constructor(private root: string) {
    if (!root) return;
    try {
      const data: Session = JSON.parse(localStorage.getItem(key(root)) ?? "null");
      if (!Array.isArray(data?.tabs)) return;
      for (const item of data.tabs) {
        if (valid(item?.path) && [item.head, item.top, item.left].every((n) => Number.isFinite(n) && n >= 0))
          this.previous.set(item.path, item);
      }
      if (Array.isArray(data.recent)) this.recent = data.recent.filter(valid);
      if (this.previous.has(data.active)) this.active = data.active;
    } catch {
      /* Storage can be unavailable in a webview with an ephemeral profile. */
    }
  }
  restore(draft: Draft) {
    const cursor = this.previous.get(draft.path);
    if (!cursor) return;
    draft.scroll = cursor.top;
    draft.left = cursor.left;
    changeDraft(draft, { selection: { anchor: Math.min(draft.state.doc.length, Math.floor(cursor.head)) } });
  }
  remember(active: string, tabs: string[], recent: string[], drafts: Map<string, Draft | null>) {
    if (!this.root) return;
    const markers = tabs.filter(valid).map((path) => {
      const draft = drafts.get(path);
      if (!draft) return this.previous.get(path) ?? { path, head: 0, top: 0, left: 0 };
      const head = draft.state.selection.main.head;
      const scroll = draft.view?.scrollDOM;
      const marker = {
        path,
        head,
        top: scroll?.scrollTop ?? draft.scroll,
        left: scroll?.scrollLeft ?? draft.left,
      };
      this.previous.set(path, marker);
      return marker;
    });
    try {
      localStorage.setItem(
        key(this.root),
        JSON.stringify({ active, tabs: markers, recent: recent.filter(valid) }),
      );
    } catch {
      /* A full storage quota must never block editing or saving. */
    }
  }
}
