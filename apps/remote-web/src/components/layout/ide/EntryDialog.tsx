//! Validates one project entry action and keeps its dialog open until the desktop confirms it.
import { useRef, useState } from "react";
import { FilePlus2, FolderPlus, Plus, X } from "lucide-react";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { Popover, PopoverOption, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { parentOf, type ExistingEntryAction, type EntryAction } from "./entryPaths";
import type { useDocuments } from "./useDocuments";

export function entryLabels(zh: boolean) {
  return {
    file: zh ? "新建文件" : "New File",
    directory: zh ? "新建文件夹" : "New Folder",
    rename: zh ? "重命名" : "Rename",
    delete: zh ? "删除" : "Delete",
  };
}

export function NewEntry({
  folder,
  zh,
  start,
}: {
  folder: string;
  zh: boolean;
  start: (action: EntryAction) => void;
}) {
  const [menu, setMenu] = useState(false);
  const label = zh ? "新建" : "New";
  const labels = entryLabels(zh);
  function select(kind: "file" | "directory") {
    setMenu(false);
    start({ kind, folder });
  }
  return (
    <Popover open={menu} onOpenChange={setMenu}>
      <PopoverTrigger className="ide-icon" aria-label={label} title={label}>
        <Plus size={17} strokeWidth={1.6} />
      </PopoverTrigger>
      <PopoverPopup className="w-44">
        <PopoverOption icon={<FilePlus2 size={16} />} label={labels.file} onClick={() => select("file")} />
        <PopoverOption
          icon={<FolderPlus size={16} />}
          label={labels.directory}
          onClick={() => select("directory")}
        />
      </PopoverPopup>
    </Popover>
  );
}

export function InlineEntry({
  kind,
  folder,
  zh,
  busy,
  error,
  submit,
  cancel,
  resetError,
}: {
  kind: "file" | "directory";
  folder: string;
  zh: boolean;
  busy?: boolean;
  error?: string;
  submit: (name: string) => void;
  cancel: () => void;
  resetError?: () => void;
}) {
  const [name, setName] = useState("");
  const labels = entryLabels(zh);
  const label = kind === "file" ? labels.file : labels.directory;
  const Icon = kind === "file" ? FilePlus2 : FolderPlus;
  return (
    <div className="ide-inline-entry" data-inline-entry={kind} title={folder || "."}>
      <Icon size={15} aria-hidden />
      <input
        autoFocus
        value={name}
        disabled={busy}
        aria-label={zh ? "文件名" : "Entry name"}
        placeholder={zh ? "文件名" : "Entry name"}
        onChange={(event) => {
          setName(event.target.value);
          resetError?.();
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          } else if (event.key === "Enter") {
            event.preventDefault();
            submit(name);
          }
        }}
      />
      <button
        type="button"
        disabled={busy}
        aria-label={zh ? "取消" : "Cancel"}
        title={zh ? "取消" : "Cancel"}
        onClick={cancel}
      >
        <X size={14} aria-hidden />
      </button>
      <span className="sr-only">{label}</span>
      {error && <span role="alert" className="text-destructive">{error}</span>}
    </div>
  );
}

export function EntryDialog({
  root,
  action,
  zh,
  entries,
  dismiss,
  changed,
}: {
  root: string;
  action: ExistingEntryAction;
  zh: boolean;
  entries: ReturnType<typeof useDocuments>["entries"];
  dismiss: () => void;
  changed: (next: string, directory: boolean) => void;
}) {
  const deleting = action.kind === "delete";
  const path = action.path;
  const folder = parentOf(path);
  const directory = action.directory;
  const original = path.slice(path.lastIndexOf("/") + 1);
  const [name, setName] = useState(original);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const title = entryLabels(zh)[action.kind];
  const affected = entries.state(path);
  const next = name.trim();
  const submit = deleting
    ? zh
      ? "移到回收站"
      : "Move to Trash"
    : title;
  const disabled = busy || !!affected?.busy || (!deleting && (!next || next === original));
  const invalid = zh ? "请输入有效的单个文件或文件夹名称" : "Enter one valid file or folder name";
  const duplicate = zh ? "该名称已存在" : "An entry with this name already exists";

  function apply() {
    const host = window.frameElement;
    if (!host || disabled) return;
    if (!deleting && (/[\\/:]/.test(next) || [".", "..", ".git"].includes(next.toLowerCase()))) {
      setError(invalid);
      return;
    }
    const destination = deleting ? "" : folder ? folder + "/" + next : next;
    if (destination && entries.state(destination).open) {
      setError(duplicate);
      return;
    }
    setBusy(true);
    function resolve(ok: boolean, reason = "") {
      setBusy(false);
      if (!ok) {
        if (reason.includes("already exists")) setError(duplicate);
        else if (reason.includes("invalid project entry name")) setError(invalid);
        else if (deleting)
          setError(
            zh
              ? "无法移到回收站，请检查权限和回收站是否可用"
              : "Could not move to Trash. Check permissions and Trash availability.",
          );
        else
          setError(
            zh
              ? title + "失败，请检查名称和目录权限"
              : "Could not rename this entry. Check the name and permissions.",
          );
        return;
      }
      if (!deleting) entries.change(path, destination);
      changed(destination, directory);
    }
    const value = { root, path, name: deleting ? undefined : next, directory, resolve };
    host.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: { action: action.kind, value },
      }),
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) dismiss();
      }}
    >
      <DialogPopup size="sm" initialFocus={deleting ? cancel : input} finalFocus={false} aria-label={title}>
        <form
          className="flex flex-col gap-3 p-4 text-[13px]"
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <b className="font-medium">{title}</b>
          <p className="max-h-28 overflow-auto text-muted-foreground [overflow-wrap:anywhere]" dir="auto">
            {path}
          </p>
          {deleting ? (
            <>
              <p>
                {directory
                  ? zh
                    ? "将此文件夹及其全部内容移到回收站？"
                    : "Move this folder and all its contents to Trash?"
                  : zh
                    ? "将此文件移到回收站？"
                    : "Move this file to Trash?"}
              </p>
              {affected?.dirty && (
                <p className="text-destructive">
                  {zh ? "未保存的修改会丢失。" : "Unsaved edits will be lost."}
                </p>
              )}
            </>
          ) : (
            <input
              ref={input}
              className="rounded border border-input bg-card px-2 py-1.5 outline-blue-500"
              aria-label={zh ? "名称" : "Name"}
              value={name}
              disabled={busy}
              onFocus={(event) => {
                const dot = name.lastIndexOf(".");
                event.target.setSelectionRange(0, !directory && dot > 0 ? dot : name.length);
              }}
              onChange={(event) => {
                setName(event.target.value);
                setError("");
              }}
            />
          )}
          {affected?.busy && (
            <p role="status">{zh ? "等待文件保存完成…" : "Waiting for the file to finish saving…"}</p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              ref={cancel}
              type="button"
              className="rounded border px-3 py-1"
              disabled={busy}
              onClick={dismiss}
            >
              {zh ? "取消" : "Cancel"}
            </button>
            <button
              type="submit"
              className={
                "rounded px-3 py-1 text-white disabled:opacity-50 " +
                (deleting ? "bg-red-600" : "bg-blue-500")
              }
              disabled={disabled}
            >
              {submit}
            </button>
          </div>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
