//! Routes context actions and tree-only shortcuts to the row under the pointer or keyboard focus.
import { ContextMenu } from "@base-ui/react/context-menu";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { workspaceShortcut } from "~/lib/platform";
import { entryLabels } from "./EntryDialog";
import { PythonIcon } from "../IdeFile";
import { FilePlus2, FolderPlus, Copy, Link2, SquarePen, Trash2 } from "lucide-react";
import { clipboardPath, folderOf, type Entry, type EntryAction } from "./entryPaths";

function move(e: KeyboardEvent<HTMLDivElement>) {
  const button = e.target;
  if (!(button instanceof HTMLButtonElement)) return;
  const buttons = Array.from(e.currentTarget.querySelectorAll("button"));
  const i = buttons.indexOf(button);
  const expanded = button.getAttribute("aria-expanded");
  switch (e.key) {
    case "ArrowDown":
      buttons[i + 1]?.focus();
      break;
    case "ArrowUp":
      buttons[i - 1]?.focus();
      break;
    case "Home":
      buttons[0]?.focus();
      break;
    case "End":
      buttons.at(-1)?.focus();
      break;
    case "ArrowRight":
      if (expanded === "false") button.click();
      else if (expanded) buttons[i + 1]?.focus();
      break;
    case "ArrowLeft":
      if (expanded === "true") button.click();
      else button.closest(".ide-children")?.parentElement?.querySelector("button")?.focus();
      break;
    default:
      return;
  }
  e.preventDefault();
}

function entryAt(target: EventTarget | null): Entry {
  const row = target instanceof Element ? target.closest("button[data-entry]") : null;
  return {
    path: row?.getAttribute("data-entry") ?? "",
    directory: !row || row.hasAttribute("aria-expanded"),
  };
}

export function TreeMenu({
  root,
  native,
  zh,
  select,
  showNew,
  start: startAction,
  children,
}: {
  root: string;
  native: boolean;
  zh: boolean;
  select: (entry: Entry) => void;
  showNew: (row: HTMLButtonElement) => void;
  start: (action: EntryAction) => void;
  children: (context?: string) => ReactNode;
}) {
  const [target, setTarget] = useState<Entry>();
  const [failed, setFailed] = useState(false);
  const returnFocus = useRef<HTMLButtonElement | null>(null);
  const chord = useRef(0);
  const labels = entryLabels(zh);

  function start(action: EntryAction) {
    // An editor opened from the menu owns focus until it is dismissed.
    returnFocus.current = null;
    startAction(action);
  }

  function copy(entry: Entry, relative: boolean) {
    const text = clipboardPath(root, entry.path, relative);
    const resolve = (ok: boolean) => setFailed(!ok);
    window.frameElement?.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: { action: "copy-path", value: { text, resolve } },
      }),
    );
  }

  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const button = event.target;
    if (!(button instanceof HTMLButtonElement) || event.nativeEvent.isComposing) return;
    if (!native) return move(event);
    const key = event.key.toLowerCase();
    const entry = entryAt(button);
    const mod = event.ctrlKey || event.metaKey;
    if (["control", "meta", "shift", "alt"].includes(key)) return;
    const prefix = event.timeStamp < chord.current;
    chord.current = 0;
    if (!mod && event.altKey && !event.shiftKey && key === "insert") {
      select(entry);
      showNew(button);
    } else if (mod && key === "k" && !event.shiftKey && !event.altKey) {
      chord.current = event.timeStamp + 2000;
    } else if (key === "c" && event.shiftKey && ((mod && prefix) || (!mod && event.altKey))) {
      copy(entry, mod);
    } else if (entry.path && !mod && !event.shiftKey && !event.altKey && (key === "f2" || key === "delete")) {
      start({ kind: key === "f2" ? "rename" : "delete", ...entry });
    } else {
      return move(event);
    }
    event.preventDefault();
  }

  return (
    <ContextMenu.Root
      disabled={!native}
      onOpenChange={(open, details) => {
        if (!open) {
          setTarget(undefined);
          return;
        }
        const element = details.event.target;
        const entry = entryAt(element);
        returnFocus.current =
          element instanceof Element ? element.closest<HTMLButtonElement>("button[data-entry]") : null;
        setTarget(entry);
        select(entry);
        setFailed(false);
      }}
    >
      <ContextMenu.Trigger
        className="ide-tree"
        onKeyDown={keyDown}
        onFocusCapture={(event) => {
          if (event.target.matches("button[data-entry]")) select(entryAt(event.target));
        }}
        onBlur={() => {
          chord.current = 0;
        }}
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest("[data-inline-entry]")) return;
          select(entryAt(event.target));
          setFailed(false);
        }}
      >
        {children(target?.path)}
      </ContextMenu.Trigger>
      {failed && (
        <p className="p-2 text-xs text-destructive" role="alert">
          {zh ? "复制失败，请检查系统剪贴板后重试" : "Copy failed. Check the clipboard and try again."}
        </p>
      )}
      <ContextMenu.Portal>
        <ContextMenu.Positioner className="z-50" collisionPadding={6}>
          <ContextMenu.Popup
            className="ide-tree-menu"
            finalFocus={() => returnFocus.current ?? false}
            aria-label={zh ? "文件操作" : "File actions"}
          >
            {target && (
              <>
                <ContextMenu.Item onClick={() => start({ kind: "file", folder: folderOf(target) })}>
                  <FilePlus2 />
                  {labels.file}…
                </ContextMenu.Item>
                <ContextMenu.Item onClick={() => start({ kind: "directory", folder: folderOf(target) })}>
                  <FolderPlus />
                  {labels.directory}…
                </ContextMenu.Item>
                <ContextMenu.Item onClick={() => start({ kind: "python", folder: folderOf(target) })}>
                  <PythonIcon />
                  {labels.python}…
                </ContextMenu.Item>
                <ContextMenu.Separator />
                <ContextMenu.Item onClick={() => copy(target, false)}>
                  <Copy />
                  {zh ? "复制路径" : "Copy Path"}
                  <kbd>Shift+Alt+C</kbd>
                </ContextMenu.Item>
                <ContextMenu.Item onClick={() => copy(target, true)}>
                  <Link2 />
                  {zh ? "复制相对路径" : "Copy Relative Path"}
                  <kbd>
                    {workspaceShortcut("K")} {workspaceShortcut("Shift+C")}
                  </kbd>
                </ContextMenu.Item>
                {target.path && (
                  <>
                    <ContextMenu.Separator />
                    <ContextMenu.Item onClick={() => start({ kind: "rename", ...target })}>
                      <SquarePen />
                      {labels.rename}…<kbd>F2</kbd>
                    </ContextMenu.Item>
                    <ContextMenu.Item onClick={() => start({ kind: "delete", ...target })}>
                      <Trash2 />
                      {labels.delete}
                      <kbd>Delete</kbd>
                    </ContextMenu.Item>
                  </>
                )}
              </>
            )}
          </ContextMenu.Popup>
        </ContextMenu.Positioner>
      </ContextMenu.Portal>
    </ContextMenu.Root>
  );
}
