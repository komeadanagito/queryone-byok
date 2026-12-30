//! Routes deliberate clicks on chat references to the workspace tools.
import { browserAddress } from "../layout/browser";
import { isDesktopEmbed } from "~/transport/link";
import { useRemoteStore } from "~/transport/store";
import type { ProseRun } from "~/lib/protocol";

const urlStart = /^https?:\/\//i;
const absolute = /^(?:[a-z]:[\\/]|\/(?!\/))/i;
const references =
  /https?:\/\/[^\s<>"'，。；！？、（）【】]+|(?:[a-z]:[\\/]|\/|\.{1,2}\/|[\w@.-]+[\\/])[^\s<>"'，。；！？、（）【】]+\.[a-z0-9]+(?:(?::|#L)\d+(?::\d+)?)?/gi;

function filePath(raw: string) {
  let path = raw;
  if (/^file:\/\//i.test(path)) {
    try {
      const file = new URL(path);
      if (file.hostname) return;
      path = decodeURIComponent(file.pathname).replace(/^\/([a-z]:\/)/i, "$1");
    } catch {
      return;
    }
  }
  path = path.replace(/^\\\\\?\\/, "").replaceAll("\\", "/");
  if (
    !absolute.test(path) &&
    !/^(?:[\w.@-]+\/)*[\w@-][\w .-]*\.[\w-]+$/.test(path)
  )
    return;
  return path.replace(/^\.\//, "");
}

function link(label: string, target: string, key: number) {
  const url = urlStart.test(target) ? browserAddress(target) : null;
  const position = !url && /(?::|#L)([1-9]\d{0,8})(?::\d+)?$/i.exec(target);
  const line = position ? Number(position[1]) : undefined;
  const file = url ? undefined : filePath(position ? target.slice(0, position.index) : target);
  if (!url && !file) return label;
  return (
    <a
      key={key}
      href={url ?? "#"}
      title={target}
      className="cursor-pointer break-all text-blue-700 underline decoration-blue-500/40 underline-offset-2 hover:decoration-current dark:text-blue-300"
      onClick={(event) => {
        event.stopPropagation();
        if (
          url &&
          (!isDesktopEmbed() || !window.matchMedia("(min-width:768px)").matches)
        ) {
          event.preventDefault();
          window.open(url, "_blank", "noopener,noreferrer");
          return;
        }
        event.preventDefault();
        const store = useRemoteStore.getState();
        if (file && !window.matchMedia("(min-width:768px)").matches)
          return store.setPreviewFilePath(file);
        window.dispatchEvent(
          new CustomEvent("workspace-link", { detail: { url, file, line } }),
        );
      }}
    >
      {label}
    </a>
  );
}

export function proseLinks(run: ProseRun) {
  if (run.href) return link(run.text, run.href, 0);
  if (run.style === "code" && !urlStart.test(run.text)) {
    if (/^v?\d+(?:\.\d+)+(?:[-+][\w.-]+)?$/i.test(run.text)) return run.text;
    return link(run.text, run.text, 0);
  }
  const pieces = [];
  let start = 0;
  for (const match of run.text.matchAll(references)) {
    const target = match[0]
      .replace(/[.,;:!?]+$/, "")
      .replace(/\)$/, (m) => (match[0].includes("(") ? m : ""));
    pieces.push(
      run.text.slice(start, match.index),
      link(target, target, match.index),
    );
    start = match.index + target.length;
  }
  return pieces.length ? [...pieces, run.text.slice(start)] : run.text;
}
