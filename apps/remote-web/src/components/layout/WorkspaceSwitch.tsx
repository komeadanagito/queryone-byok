//! Keeps the Agent and IDE switch in the same window corner across both views.
import { ArrowUpRight } from "lucide-react";
import { createPortal } from "react-dom";

export function WorkspaceSwitch({ label, onClick, host }: {
  label: string;
  onClick?: () => void;
  host?: Element | null;
}) {
  const button = (
    <button
      type="button"
      className="flex h-6 min-w-[100px]! cursor-pointer items-center justify-center gap-1 rounded-full bg-blue-500 px-2.5 text-xs text-white hover:!bg-blue-600"
      onClick={onClick}
    >
      {label}
      <ArrowUpRight size={13} />
    </button>
  );
  return host ? createPortal(button, host) : button;
}
