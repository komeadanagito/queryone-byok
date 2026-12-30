//! Lets users review individual on-disk changes and explicitly resolve unsaved conflicts.
import { useEffect, useState } from "react";
import { Compartment, StateEffect, type Text } from "@codemirror/state";
import { getChunks, getOriginalDoc, goToNextChunk, goToPreviousChunk, unifiedMergeView } from "@codemirror/merge";
import { EditorView } from "@codemirror/view";
import { ChevronDown, ChevronUp, FileDiff } from "lucide-react";
import type { Draft } from "../Editor";
import { changeDraft, updateFromDisk, textChanges } from "./edits";

const review = new Compartment();

export function DiskReview({
  draft,
  refresh,
  zh,
  source,
  comparison,
  closeComparison,
}: {
  draft: Draft;
  refresh: () => void;
  zh: boolean;
  source: boolean;
  comparison?: Text;
  closeComparison: () => void;
}) {
  const historical = !draft.review && !!comparison;
  const original = draft.review ?? comparison;
  const disk = draft.conflict;
  const [position, setPosition] = useState("");
  useEffect(() => {
    const view = draft.view;
    if (!source || !original || !view || disk !== undefined) return;
    const extension = unifiedMergeView({
      original,
      mergeControls: historical ? false : (kind, act) => {
        const accept = kind === "accept";
        const button = document.createElement("button");
        button.name = kind;
        button.title = accept
          ? zh
            ? "接受这处修改"
            : "Accept this change"
          : zh
            ? "拒绝这处修改"
            : "Reject this change";
        button.setAttribute("aria-label", button.title);
        button.textContent = accept ? (zh ? "接受" : "Accept") : zh ? "拒绝" : "Reject";
        button.onclick = (e) => {
          act(e);
          draft.review = getChunks(view.state)?.chunks.length ? getOriginalDoc(view.state) : undefined;
          refresh();
        };
        return button;
      },
    });
    function locate(editor: EditorView) {
      const { state } = editor;
      const chunks = getChunks(state)?.chunks ?? [];
      const next = chunks.findIndex(chunk => chunk.fromB > state.selection.main.head);
      setPosition(chunks.length ? (next < 0 ? chunks.length : Math.max(1, next)) + " / " + chunks.length : "");
    }
    const extensions = [extension, EditorView.updateListener.of(update => {
      if (update.selectionSet || update.docChanged) locate(update.view);
    })];
    view.dispatch({
      effects: review.get(view.state)
        ? review.reconfigure(extensions)
        : StateEffect.appendConfig.of(review.of(extensions)),
    });
    locate(view);
    return () => {
      if (draft.view === view) view.dispatch({ effects: review.reconfigure([]) });
      else if (review.get(draft.state)) changeDraft(draft, { effects: review.reconfigure([]) });
    };
  }, [draft, disk, original, historical, source, refresh, zh]);

  if (disk !== undefined) {
    function resolve(keep: boolean) {
      if (keep) {
        draft.original = disk!;
        draft.saved = draft.state.toText(disk!);
        draft.dirty = !draft.state.doc.eq(draft.saved);
        draft.conflict = undefined;
      } else {
        draft.dirty = false;
        updateFromDisk(draft, disk!);
      }
      draft.review = undefined;
      draft.error = "";
      refresh();
    }
    return (
      <div className="ide-review" role="alert">
        <span>
          {zh ? "磁盘文件已更新，你的修改尚未保存" : "File changed on disk. Your edits are unsaved."}
        </span>
        <button onClick={() => resolve(true)}>{zh ? "保留我的修改" : "Keep my edits"}</button>
        <button onClick={() => resolve(false)}>{zh ? "使用磁盘版本" : "Use disk version"}</button>
      </div>
    );
  }
  if (!original) return null;
  const previous = zh ? "上一处修改" : "Previous change";
  const next = zh ? "下一处修改" : "Next change";
  function move(forward: boolean) {
    if (!draft.view) return;
    (forward ? goToNextChunk : goToPreviousChunk)(draft.view);
    draft.view.focus();
  }
  function finish(revert: boolean) {
    if (revert) {
      if (
        draft.dirty &&
        !window.confirm(
          zh ? "撤销全部更改，包括之后的手动编辑？" : "Revert all changes, including subsequent edits?",
        )
      )
        return;
      changeDraft(draft, {
        changes: textChanges(draft.state.doc.toString(), original!.toString()),
        userEvent: "input.revert",
      });
    }
    draft.review = undefined;
    refresh();
  }
  return (
    <div className="ide-review">
      <FileDiff size={15} />
      <span>{historical ? (zh ? "历史改动" : "Recorded changes") : (zh ? "外部修改已同步" : "External changes loaded")}</span>
      {source && position && (
        <div className="ide-change-navigation">
          <button title={previous} aria-label={previous} onClick={() => move(false)}><ChevronUp size={14} /></button>
          <output>{position}</output>
          <button title={next} aria-label={next} onClick={() => move(true)}><ChevronDown size={14} /></button>
        </div>
      )}
      {historical ? (
        <button onClick={closeComparison}>{zh ? "关闭对比" : "Close comparison"}</button>
      ) : <>
        <button onClick={() => finish(true)}>{zh ? "撤销全部" : "Revert all"}</button>
        <button className="ide-keep" onClick={() => finish(false)}>{zh ? "接受全部" : "Accept all"}</button>
      </>}
    </div>
  );
}
