//! Attaches editor tools only to a live view and releases them before a tab is reused.
import { useLayoutEffect, useState } from "react";
import { Compartment, StateEffect, type Extension } from "@codemirror/state";
import type { Draft } from "../Editor";
import { changeDraft } from "./edits";

export function useEditorExtension(draft: Draft | null | undefined, extension: Extension | undefined) {
  const [slot] = useState(() => new Compartment());
  useLayoutEffect(() => {
    const view = draft?.view;
    if (!draft || !view || !extension) return;
    view.dispatch({
      effects: slot.get(view.state)
        ? slot.reconfigure(extension)
        : StateEffect.appendConfig.of(slot.of(extension)),
    });
    return () => {
      if (slot.get(draft.state)) changeDraft(draft, { effects: slot.reconfigure([]) });
    };
  }, [draft, draft?.path, extension, slot]);
}
