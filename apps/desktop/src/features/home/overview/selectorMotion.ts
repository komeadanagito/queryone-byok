//! Adds spring feedback without interrupting the selector's positional transition.
import type { MouseEvent } from "react";

export function springSelection(event: MouseEvent<HTMLDivElement>) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const button = (event.target as Element).closest("button");
  const thumb = event.currentTarget.firstElementChild;
  if (!button || !thumb) return;
  const start = getComputedStyle(thumb).scale;
  for (const animation of thumb.getAnimations()) {
    if (animation.id === "selection") animation.cancel();
  }
  thumb.animate(
    [
      { scale: start === "none" ? "1" : start },
      { scale: "0.89 0.84", offset: 0.16 },
      { scale: "1.085 0.95", offset: 0.39 },
      { scale: "0.975 1.06", offset: 0.61 },
      { scale: "1.012 0.99", offset: 0.81 },
      { scale: "1" },
    ],
    { id: "selection", duration: 460 },
  );
}
