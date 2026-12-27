//! Drives press and release feedback in both the desktop shell and Agent document.

// Underdamped unit displacement at rest. The compositor interpolates samples at display rate.
function spring(t: number, frequency: number) {
  return Math.exp(-10 * t) * (Math.cos(frequency * t) + 10 / frequency * Math.sin(frequency * t));
}

const curve = Array.from({ length: 73 }, (_, i) =>
  i === 72 ? [0, 0] : [spring(i / 120, 24), spring(i / 120, 29)],
);

export function rebound(width: number, height: number) {
  const dx = Math.min(0.105, 4 / Math.max(width, 1));
  const dy = Math.min(0.17, 5 / Math.max(height, 1));
  return curve.map(([x, y]) => [1 - dx * x, 1 - dy * y]);
}

const actions = [
  "button", "summary", "a[href]", "label[for]", "select", "input:is([type=button],[type=submit],[type=checkbox],[type=radio])",
  ...["button", "tab", "switch", "checkbox", "radio", "option", "menuitem", "menuitemradio", "menuitemcheckbox", "treeitem", "combobox", "link"].map(role => `[role="${role}"]`),
  ".cursor-pointer", "input:is([type=reset],[type=image])", "[tabindex='0'][aria-expanded]",
].join(",");

export function installInteractionMotion() {
  if (!Element.prototype.animate) return;
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const active = new Map<HTMLElement, Animation>();
  let down: { id: number; node: HTMLElement; frames: Keyframe[] } | undefined;

  function target(event: Event) {
    if (reduced.matches || !(event.target instanceof Element)) return;
    const node = event.target.closest<HTMLElement>(actions);
    if (!(node instanceof HTMLElement) || node.closest(':disabled,[aria-disabled="true"],[inert],[role="separator"],[contenteditable="true"],.monaco-editor,.xterm')) return;
    return node;
  }

  function frames(node: HTMLElement) {
    return rebound(node.offsetWidth, node.offsetHeight).map(([x, y]) => ({ scale: `${x} ${y}` }));
  }

  function play(node: HTMLElement, keys: Keyframe[], hold = false) {
    active.get(node)?.cancel();
    const animation = node.animate(keys, hold
      ? { duration: 85, easing: "ease-out", fill: "forwards" }
      : { duration: 600 });
    active.set(node, animation);
    const clear = () => {
      if (active.get(node) === animation) active.delete(node);
    };
    animation.oncancel = clear;
    if (!hold) animation.onfinish = clear;
  }

  function cancel() {
    if (down) active.get(down.node)?.cancel();
    down = undefined;
  }

  // Capture observes portals and controls that stop propagation without taking pointer capture
  // away from splitters, scrolling, text selection or drag-and-drop.
  document.addEventListener("pointerdown", (e) => {
    if (!e.isPrimary || e.button !== 0) return;
    cancel();
    const node = target(e);
    if (!node) return;
    const keys = frames(node);
    down = { id: e.pointerId, node, frames: keys };
    play(node, [{ scale: getComputedStyle(node).scale }, keys[0]], true);
  }, true);
  window.addEventListener("pointerup", (e) => {
    if (down?.id !== e.pointerId) return;
    const { node, frames: keys } = down;
    cancel();
    if (node.isConnected && !reduced.matches) play(node, keys);
  }, true);
  window.addEventListener("pointercancel", (e) => {
    if (down?.id === e.pointerId) cancel();
  }, true);
  document.addEventListener("click", (e) => {
    if (e.detail !== 0) return;
    const node = target(e);
    if (node) play(node, frames(node));
  }, true);
  window.addEventListener("blur", cancel);
  window.addEventListener("pagehide", cancel);
  reduced.addEventListener("change", () => {
    cancel();
    for (const animation of active.values()) animation.cancel();
    active.clear();
  });
}
