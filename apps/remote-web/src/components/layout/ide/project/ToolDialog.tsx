//! Keeps keyboard focus, headings and closing behavior consistent across IDE tools.
import type { ReactNode, RefObject } from "react";
import { X } from "lucide-react";
import { Dialog, DialogPopup } from "~/components/ui/dialog";

export function ToolDialog({
  title,
  zh,
  close,
  children,
  focus,
  wide,
  actions,
}: {
  title: string;
  zh: boolean;
  close: () => void;
  children: ReactNode;
  focus?: RefObject<HTMLElement | null>;
  wide?: boolean;
  actions?: ReactNode;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup
        size={wide ? "xl" : "lg"}
        aria-label={title}
        className="ide-dialog"
        initialFocus={focus}
        finalFocus={false}
      >
        <header>
          <strong>{title}</strong>
          <div className="ml-auto flex items-center gap-1">{actions}</div>
          <button onClick={close} aria-label={zh ? "关闭" : "Close"}>
            <X size={15} />
          </button>
        </header>
        {children}
      </DialogPopup>
    </Dialog>
  );
}
