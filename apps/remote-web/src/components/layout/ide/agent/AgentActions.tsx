//! Routes explicit editor actions to the active project conversation without consuming unrelated drafts.
import { useMemo, useRef, useState } from "react";
import { Prec } from "@codemirror/state";
import { keymap } from "@codemirror/view";
import { MessageSquarePlus, WandSparkles, Settings2, Sparkles } from "lucide-react";
import { placeKey, useRemoteStore } from "~/transport/store";
import { insertQuote } from "../../../chat/commentActions";
import type { Draft } from "../Editor";
import type { Action } from "../Navigation";
import type { Issue } from "../language/Problems";
import { useEditorExtension } from "../project/extension";
import { sourceContext } from "./context";
import { inlineCompletion } from "./inline";
import { localTools } from "../project/native";

function showChat(root: string, zh: boolean) {
  const s = useRemoteStore.getState();
  if (s.place?.workspace !== root) {
    s.toast(zh ? "请先切换到当前项目的对话" : "Select a conversation in this project first", "error");
    return false;
  }
  window.dispatchEvent(new Event("ide-reveal-chat"));
  return true;
}

function canSend(s: ReturnType<typeof useRemoteStore.getState>) {
  const key = placeKey(s.place);
  return s.online && !s.draftTextByKey[key] && !s.quotesByKey[key]?.length && !s.terminalDrafts[key];
}

export function Repair({
  root,
  zh,
  excerpt,
  diagnostic = false,
  close,
}: {
  root: string;
  zh: boolean;
  excerpt: () => string;
  diagnostic?: boolean;
  close?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const send = useRemoteStore(canSend);
  const label = send
    ? zh
      ? "发送给 Agent 修复"
      : "Send to Agent for repair"
    : zh
      ? "添加到 Agent"
      : "Add to Agent";
  const submit = async () => {
    if (busy || !showChat(root, zh)) return;
    const s = useRemoteStore.getState();
    const quote = excerpt();
    close?.();
    if (!send || !canSend(s)) {
      insertQuote(quote);
      return;
    }
    const task = diagnostic
      ? zh
        ? "请修复下面的诊断，并验证问题已解决。"
        : "Fix this diagnostic and verify the fix."
      : zh
        ? "请定位并修复下面的失败，重新运行原命令验证结果。"
        : "Fix the failure below and rerun the original command to verify it.";
    setBusy(true);
    try {
      await s.sendPrompt(task + "\n\n" + quote.replace(/^/gm, "> "));
    } finally {
      setBusy(false);
    }
  };
  return (
    <button
      type="button"
      className="ide-repair inline-flex shrink-0 items-center gap-1 px-1.5 text-xs"
      disabled={busy}
      aria-label={label}
      title={label}
      onClick={submit}
    >
      <WandSparkles size={14} />
      {!diagnostic && <span>{label}</span>}
    </button>
  );
}

export function useAgent(root: string, draft: Draft | null | undefined, issues: Issue[], zh: boolean) {
  const current = useRef(issues);
  current.current = issues;
  const attach = useMemo(
    () => () => {
      if (!draft || !showChat(root, zh)) return false;
      insertQuote(sourceContext(draft, current.current, zh));
      return true;
    },
    [draft, root, zh],
  );
  const extension = useMemo(() => Prec.highest(keymap.of([{ key: "Mod-l", run: attach }])), [attach]);
  useEditorExtension(draft, extension);
  const path = draft?.path;
  const inline = useMemo(
    () => (path && localTools(root) && !draft?.state.readOnly ? inlineCompletion(root, path, zh) : undefined),
    [root, path, zh, draft?.state.readOnly],
  );
  useEditorExtension(draft, inline?.extension);
  const actions: Action[] = draft
    ? [
        {
          title: zh ? "添加到 Agent" : "Add to Agent",
          icon: MessageSquarePlus,
          shortcut: "Ctrl+L",
          run: attach,
        },
      ]
    : [];
  if (inline && draft) {
    const run = (settings = false) => {
      const view = draft.view;
      if (!view) return;
      view.focus();
      inline.run(view, settings);
    };
    actions.push(
      {
        title: zh ? "AI 行内补全" : "Inline AI completion",
        shortcut: "Alt+\\",
        icon: Sparkles,
        run: () => run(),
      },
      { title: zh ? "补全模型" : "Completion model", icon: Settings2, run: () => run(true) },
    );
  }
  return actions;
}
