//! Drives the pixel companion from the active turn without updating React on each frame.
import { memo, useEffect, useRef, useSyncExternalStore } from "react";
import { petTheme } from "../../../../agent-avatars";
import {
  animatePet,
  agents,
  type Action,
} from "../../../../agent-avatars/motion";
import type { ToolInfo } from "~/lib/protocol";
import { useRemoteStore } from "~/transport/store";

import "./composerPet.css";

function toolAction(tool?: ToolInfo): Action {
  const kind = tool?.kind;
  if (kind === "edit" || kind === "search" || kind === "read") return kind;
  const name = tool?.command || tool?.title || kind || "";
  if (/\bgit\s+diff\b/i.test(name)) return "diff";
  if (/\bgit\s+commit\b/i.test(name)) return "commit";
  if (/\b(test|pytest|vitest|jest)\b/i.test(name)) return "test";
  if (/\b(build|compile|make)\b/i.test(name)) return "build";
  if (/\b(debug|lldb|gdb)\b/i.test(name)) return "debug";
  if (/\b(upload|push)\b/i.test(name)) return "upload";
  if (/\b(download|pull|fetch)\b/i.test(name)) return "download";
  if (/\b(ls|find|tree)\b/.test(name)) return "files";
  if (/browser|webview/i.test(name)) return "browser";
  if (/apply_patch/i.test(name)) return "patch";
  if (/handoff|delegate/i.test(name)) return "handoff";
  if (/plan/i.test(name)) return "plan";
  return kind === "run" ? "run" : "tool";
}

export const ComposerPet = memo(function ComposerPet({
  agent,
}: {
  agent: string;
}) {
  const action = useRemoteStore(({ chat, rows, online, gate }): Action => {
    if (chat?.asked?.length) return "wait";
    if (chat?.error) return "error";
    if (chat?.retry) return "retry";
    if (!chat?.running && !chat?.externalRunning)
      return gate === "ready" && !online ? "offline" : "idle";
    const row = rows.at(-1);
    if (row?.kind === "assistant") return "reply";
    if (row?.kind === "todos") return "plan";
    if (
      row?.kind !== "tool" ||
      row.status === "done" ||
      row.status === "completed"
    )
      return "think";
    if (row.status === "error") return "error";
    return toolAction(row.tool);
  });
  const theme = useSyncExternalStore(
    petTheme.subscribe,
    petTheme.get,
    petTheme.get,
  );
  const canvas = useRef<HTMLCanvasElement>(null);
  const index = agents.indexOf(agent);
  const previous = useRef({ agent, action });
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const old = previous.current;
    previous.current = { agent, action };
    return animatePet(
      c,
      index,
      action,
      theme,
      old.agent === agent ? old.action : action,
    );
  }, [index, agent, action, theme]);
  if (index < 0) return null;
  return (
    <canvas
      ref={canvas}
      width={192}
      height={192}
      className="composer-pet"
      data-pet={agent}
      data-action={action}
      aria-hidden="true"
    />
  );
});
