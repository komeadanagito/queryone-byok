//! Keeps keyboard navigation in IDE button menus, including the first keystroke after Alt+Insert.
import type { ComponentProps, KeyboardEvent } from "react";
import { PopoverPopup } from "~/components/ui/popover";

function commands(menu: HTMLDivElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>("button:enabled")).filter(
    (item) => item.getClientRects().length && item.getAttribute("aria-disabled") !== "true",
  );
}

function focusCommand(menu: HTMLDivElement | null) {
  if (!menu) return;
  // Base UI normally waits a frame, which can send the first arrow back to the project tree.
  const items = commands(menu);
  (items.find((item) => item.getAttribute("aria-current") === "true") ?? items[0])?.focus({
    preventScroll: true,
  });
}

function navigate(event: KeyboardEvent<HTMLDivElement>) {
  if (
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    !(event.target instanceof HTMLButtonElement) ||
    !["Home", "End", "ArrowUp", "ArrowDown"].includes(event.key)
  )
    return;
  const items = commands(event.currentTarget);
  const current = items.indexOf(event.target);
  if (current < 0) return;
  event.preventDefault();
  if (event.key === "Home") items[0].focus();
  else if (event.key === "End") items.at(-1)?.focus();
  else items[(current + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
}

export function MenuPopup(props: ComponentProps<typeof PopoverPopup>) {
  return <PopoverPopup {...props} ref={focusCommand} initialFocus={false} onKeyDown={navigate} />;
}
