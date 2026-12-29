//! Renders the same pixel actions on the composer and the desktop rail.
import { draw } from "./drawPet";
import codexParts from "./codex-parts.png";
import type { PetTheme } from "./index";
export const agents = [
  "cursor",
  "opencode",
  "antigravity",
  "codex",
  "claude_code",
];
const actions = [
  "idle",
  "think",
  "search",
  "read",
  "edit",
  "run",
  "wait",
  "done",
  "error",
  "sleep",
  "wave",
  "walk",
  "plan",
  "files",
  "patch",
  "diff",
  "test",
  "build",
  "debug",
  "browser",
  "upload",
  "download",
  "commit",
  "tool",
  "handoff",
  "reply",
  "pause",
  "retry",
  "approved",
  "offline",
] as const;
export type Action = (typeof actions)[number];

let face: HTMLImageElement | undefined;
export function animatePet(
  c: HTMLCanvasElement,
  index: number,
  action: Action,
  theme: PetTheme,
  previous?: Action,
) {
  const finished =
    action === "idle" &&
    previous !== undefined &&
    !["idle", "offline", "error"].includes(previous);
  const approved =
    previous === "wait" && action !== "wait" && action !== "error";
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const img = (face ??= new Image());
  if (!img.src) img.src = codexParts;
  let id = 0,
    visible = false,
    disposed = false,
    start = performance.now(),
    last = 0;
  function frame(now: number) {
    if (!c || disposed || !visible || document.hidden) return;
    const still = reduced.matches || theme === "still";
    const seconds = still ? 0 : (now - start) / 1000;
    const state = still
      ? action
      : finished && seconds < 1.3
        ? "done"
        : approved && seconds < 0.6
          ? "approved"
          : action === "idle" && seconds > 90
            ? "sleep"
            : action;
    if (
      !last ||
      still ||
      now - last >= (state === "idle" || state === "sleep" ? 50 : 0)
    ) {
      draw(c, index, actions.indexOf(state), seconds, img, 0, 0);
      last = now;
    }
    if (
      !still &&
      !(
        previous === undefined &&
        (action === "idle" || (action === "done" && seconds > 1.6))
      )
    )
      id = requestAnimationFrame(frame);
  }
  function resume() {
    cancelAnimationFrame(id);
    if (index === 3 && (!img.complete || !img.naturalWidth)) return;
    last = 0;
    frame(performance.now());
  }
  const observer = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    resume();
  });
  observer.observe(c);
  img.addEventListener("load", resume);
  reduced.addEventListener("change", resume);
  document.addEventListener("visibilitychange", resume);
  return () => {
    disposed = true;
    cancelAnimationFrame(id);
    observer.disconnect();
    img.removeEventListener("load", resume);
    reduced.removeEventListener("change", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}
