//! Provides the common tool window caption and its hide button.
import { Minus } from "lucide-react";
import type { ReactNode } from "react";
import type { Action } from "./Navigation";

export function ToolButton({ icon: Icon, title, run, disabled }: Action & { disabled?: boolean }) {
  return (
    <button className="ide-icon" disabled={disabled} title={title} aria-label={title} onClick={run}>
      <Icon size={16} strokeWidth={1.65} />
    </button>
  );
}

export function ToolHeader({
  title,
  zh,
  hide,
  children,
}: {
  title: ReactNode;
  zh: boolean;
  hide: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="ide-tool-header">
      <span className="mr-auto min-w-0 truncate">{title}</span>
      {children}
      <ToolButton icon={Minus} title={zh ? "隐藏工具窗口" : "Hide tool window"} run={hide} />
    </div>
  );
}
