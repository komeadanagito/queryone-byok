//! Resizes the IDE panes while keeping the chat header and body aligned.
import { useLayoutEffect, useRef } from "react";

export function Divider({ pane, label }: { pane: "files" | "chat" | "list" | "terminal"; label: string }) {
  const handleRef = useRef<HTMLDivElement>(null);
  const direction = pane === "files" ? 1 : -1;
  const horizontal = pane === "terminal";
  const variable = `--${pane}-size`;
  // The chat body and the IDE are siblings and must share the same list width.
  function owner(handle: HTMLElement) {
    const ide = handle.closest<HTMLElement>("[data-project-ide]")!;
    return pane === "list" ? ide.parentElement! : ide;
  }
  useLayoutEffect(() => {
    if (pane !== "list") return;
    const container = owner(handleRef.current!);
    return () => {
      container.style.removeProperty(variable);
    };
  }, [pane, variable]);
  const start = useRef(0);

  return (
    <div
      role="separator"
      aria-orientation={horizontal ? "horizontal" : "vertical"}
      aria-label={label}
      ref={handleRef}
      className={`absolute z-30 touch-none select-none after:absolute hover:after:bg-blue-500 active:after:bg-blue-500 ${
        horizontal
          ? "inset-x-0 -top-1 h-2 cursor-row-resize after:inset-x-0 after:top-[3px] after:h-0.5"
          : "inset-y-0 w-2 cursor-col-resize after:inset-y-0 after:left-[3px] after:w-0.5 " +
            (pane === "chat" ? "-right-1" : "-left-1")
      }`}
      onPointerDown={(e) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.preventDefault();
        const handle = e.currentTarget;
        const ide = handle.closest<HTMLElement>("[data-project-ide]")!;
        const panel = ide.querySelector(
          {
            files: "[data-files]",
            chat: "[data-chat-tabs]",
            list: "#ide-project-conversations",
            terminal: "[data-ide-terminal]",
          }[pane],
        )!;
        const bounds = panel.getBoundingClientRect();
        start.current = horizontal ? bounds.height + e.clientY : bounds.width - direction * e.clientX;
        if (pane === "chat" && ide.dataset.list === "true") {
          const list = ide.querySelector("#ide-project-conversations")!;
          start.current += list.getBoundingClientRect().width;
        }
        handle.setPointerCapture(e.pointerId);
        ide.dataset.resizing = "";
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const container = owner(e.currentTarget);
        const combined = pane === "chat" && container.dataset.list === "true";
        const size = start.current + direction * (horizontal ? e.clientY : e.clientX);
        container.style.setProperty(combined ? "--combined-size" : variable, `${Math.round(size)}px`);
      }}
      onLostPointerCapture={(e) =>
        e.currentTarget.closest("[data-project-ide]")?.removeAttribute("data-resizing")
      }
      onDoubleClick={(e) => {
        const container = owner(e.currentTarget);
        container.style.removeProperty(variable);
        if (pane === "chat") container.style.removeProperty("--combined-size");
      }}
    />
  );
}
