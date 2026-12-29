//! Keeps the slash list above the active composer without resizing the conversation.
import { autoUpdate, computePosition, flip, offset, shift, size } from "@floating-ui/dom";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";
import { cn } from "~/lib/utils";
import type { SlashCommand } from "./slash";

export function SlashMenu({
  id,
  label,
  anchor,
  commands,
  selected,
  select,
  choose,
  dismiss,
}: {
  id: string;
  label: string;
  anchor: RefObject<HTMLDivElement | null>;
  commands: SlashCommand[];
  selected: number;
  select: (index: number) => void;
  choose: (command: SlashCommand) => void;
  dismiss: () => void;
}) {
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; width: number; maxHeight: number }>();
  const rows = useVirtualizer({
    count: commands.length,
    getScrollElement: () => menu.current,
    estimateSize: () => 34,
    overscan: 4,
  });
  useLayoutEffect(() => {
    const reference = anchor.current;
    const list = menu.current;
    if (!reference || !list) return;
    let revision = 0;
    const update = autoUpdate(reference, list, () => {
      const request = ++revision;
      let width = 0;
      let maxHeight = 0;
      void computePosition(reference, list, {
        strategy: "fixed",
        placement: "top-start",
        middleware: [
          offset(8),
          flip({ padding: 8 }),
          shift({ padding: 8 }),
          size({
            padding: 8,
            apply({ rects, availableHeight, availableWidth }) {
              width = Math.min(rects.reference.width, availableWidth, 520);
              maxHeight = Math.min(availableHeight, window.innerHeight * 0.4, 320);
            },
          }),
        ],
      }).then(({ x, y }) => {
        if (request === revision) setPosition({ left: Math.round(x), top: Math.round(y), width, maxHeight });
      });
    });
    return () => {
      revision++;
      update();
    };
  }, [anchor]);
  useLayoutEffect(() => {
    const outside = (event: PointerEvent) => {
      const node = event.target as Node;
      if (!menu.current?.contains(node) && !anchor.current?.contains(node)) dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    return () => document.removeEventListener("pointerdown", outside, true);
  }, [anchor, dismiss]);
  useLayoutEffect(() => {
    rows.scrollToIndex(selected, { align: "auto" });
  }, [rows, selected, commands.length]);
  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={menu}
      id={id}
      role="listbox"
      aria-label={label}
      className="dropdown-glass fixed z-[130] overflow-y-auto overscroll-contain rounded-[16px] p-1.5 text-popover-foreground"
      style={position ?? { visibility: "hidden" }}
      onMouseDown={(event) => event.preventDefault()}
    >
      <div className="relative" style={{ height: rows.getTotalSize() }}>
        {rows.getVirtualItems().map(({ index, start, size }) => {
          const command = commands[index];
          return (
            <button
              key={command.label}
              type="button"
              tabIndex={-1}
              id={id + "-" + index}
              role="option"
              aria-selected={index === selected}
              onPointerMove={(event) => {
                if (event.pointerType === "mouse" && index !== selected) select(index);
              }}
              onClick={() => choose(command)}
              className={cn(
                "absolute inset-x-0 flex w-full cursor-pointer items-center justify-between gap-3 rounded-[10px] px-2.5 text-left text-xs",
                index === selected ? "bg-accent text-foreground" : "hover:bg-accent/70",
              )}
              style={{ top: start, height: size }}
            >
              <span className="truncate font-mono font-semibold">{command.label}</span>
              <span className="truncate text-muted-foreground">{command.detail}</span>
            </button>
          );
        })}
      </div>
    </div>,
    document.body,
  );
}
