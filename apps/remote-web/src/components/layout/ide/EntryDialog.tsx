//! Validates one project entry action and keeps its dialog open until the desktop confirms it.
import { useId, useRef, useState } from "react";
import { CornerDownLeft, FilePlus2, FolderPlus, Plus, X } from "lucide-react";
import { Dialog, DialogPopup } from "~/components/ui/dialog";
import { Popover, PopoverOption, PopoverTrigger } from "~/components/ui/popover";
import { MenuPopup } from "./MenuPopup";
import { parentOf, type EntryAction } from "./entryPaths";
import { IdeFile, PythonIcon } from "../IdeFile";
import type { useDocuments } from "./useDocuments";

export function entryLabels(zh: boolean) {
  return {
    file: zh ? "新建文件" : "New File",
    directory: zh ? "新建文件夹" : "New Folder",
    python: zh ? "Python 文件" : "Python File",
    rename: zh ? "重命名" : "Rename",
    delete: zh ? "删除" : "Delete",
  };
}

export function NewEntry({
  folder,
  zh,
  start,
  open,
  returnFocus,
  toggle,
}: {
  folder: string;
  zh: boolean;
  start: (action: EntryAction) => void;
  open: boolean;
  returnFocus: () => HTMLButtonElement | boolean;
  toggle: (open: boolean) => void;
}) {
  const label = zh ? "新建" : "New";
  const labels = entryLabels(zh);
  function select(kind: "file" | "directory" | "python") {
    toggle(false);
    start({ kind, folder });
  }
  return (
    <Popover open={open} onOpenChange={toggle}>
      <PopoverTrigger className="ide-icon" aria-label={label} title={label + " (Alt+Insert)"}>
        <Plus size={17} strokeWidth={1.6} />
      </PopoverTrigger>
      <MenuPopup className="ide-new-menu w-48" finalFocus={returnFocus}>
        <PopoverOption icon={<FilePlus2 size={16} />} label={labels.file} onClick={() => select("file")} />
        <PopoverOption
          icon={<FolderPlus size={16} />}
          label={labels.directory}
          onClick={() => select("directory")}
        />
        <PopoverOption icon={<PythonIcon />} label={labels.python} onClick={() => select("python")} />
      </MenuPopup>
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
  name,
  change,
}: {
  kind: "file" | "directory";
  folder: string;
  zh: boolean;
  busy?: boolean;
  error?: string;
  submit: () => void;
  cancel: () => void;
  name: string;
  change: (name: string) => void;
}) {
  const labels = entryLabels(zh);
  const label = labels[kind];
  const placeholder = zh ? (kind === "file" ? "文件名" : "文件夹名") : "Entry name";
  const Icon = kind === "file" ? FilePlus2 : FolderPlus;
  return (
    <div
      className="ide-inline-entry"
      data-inline-entry={kind}
      title={folder || "."}
      style={{ "--entry-depth": folder ? folder.split("/").length + 1 : 1 } as React.CSSProperties}
    >
      <Icon size={15} aria-hidden />
      <input
        autoFocus
        value={name}
        disabled={busy}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Escape") {
            event.preventDefault();
            cancel();
          } else if (event.key === "Enter") {
            event.preventDefault();
            submit();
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

const unitTest = `import unittest


class TestCase(unittest.TestCase):
    def test_example(self):
        self.skipTest("TODO")


if __name__ == "__main__":
    unittest.main()
`;

export function EntryDialog({
  root,
  action,
  zh,
  entries,
  dismiss,
  changed,
}: {
  root: string;
  action: EntryAction;
  zh: boolean;
  entries: ReturnType<typeof useDocuments>["entries"];
  dismiss: () => void;
  changed: (next: string, directory: boolean) => void;
}) {
  const creating = "folder" in action;
  const deleting = action.kind === "delete";
  const path = creating ? "" : action.path;
  const folder = creating ? action.folder : parentOf(path);
  const directory = creating ? action.kind === "directory" : action.directory;
  const original = path.slice(path.lastIndexOf("/") + 1);
  const [name, setName] = useState(original);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const python = action.kind === "python";
  const labels = entryLabels(zh);
  const title = python ? (zh ? "新建 Python 文件" : "New Python File") : labels[action.kind];
  const templates = [
    labels.python,
    zh ? "Python 单元测试" : "Python Unit Test",
    zh ? "Python 存根" : "Python Stub",
  ];
  const [selected, setSelected] = useState(0);
  const list = useId();
  const affected = creating ? undefined : entries.state(path);
  const stem = python ? name.trim().replace(/\.pyi?$/i, "") : name.trim();
  const next = python ? stem + (selected === 2 ? ".pyi" : ".py") : stem;
  const submit = deleting
    ? zh
      ? "移到回收站"
      : "Move to Trash"
    : creating
      ? zh
        ? "创建"
        : "Create"
      : title;
  const disabled = busy || !!affected?.busy || (!deleting && (!stem || next === original));
  const invalid = zh ? "请输入有效的单个文件或文件夹名称" : "Enter one valid file or folder name";
  const duplicate = zh ? "该名称已存在" : "An entry with this name already exists";

  function apply() {
    const host = window.frameElement;
    if (!host || disabled) return;
    if (!deleting && (/[\\/:]/.test(next) || /^\.+$/.test(stem) || next.toLowerCase() === ".git")) {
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
              : "Could not " +
                  (creating ? "create" : "rename") +
                  " this entry. Check the name and permissions.",
          );
        return;
      }
      if (!creating) entries.change(path, destination);
      changed(destination, directory);
    }
    const value = creating
      ? { root, folder, name: next, directory, text: python && selected === 1 ? unitTest : "", resolve }
      : { root, path, name: deleting ? undefined : next, directory, resolve };
    host.dispatchEvent(
      new CustomEvent("workspace-tool", {
        detail: { action: creating ? "create" : action.kind, value },
      }),
    );
  }

  if (action.kind === "file" || action.kind === "directory") {
    return (
      <InlineEntry
        kind={action.kind}
        folder={folder}
        zh={zh}
        busy={busy}
        error={error}
        submit={apply}
        cancel={dismiss}
        name={name}
        change={(value) => {
          setName(value);
          setError("");
        }}
      />
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) dismiss();
      }}
    >
      <DialogPopup
        size="sm"
        className="ide-entry"
        initialFocus={deleting ? cancel : input}
        finalFocus={false}
        aria-label={title}
      >
        <form
          className={deleting ? "ide-entry-delete" : "ide-entry-name"}
          onSubmit={(event) => {
            event.preventDefault();
            apply();
          }}
        >
          <b title={creating ? folder || root : path}>{title}</b>
          {deleting && (
            <p className="max-h-28 overflow-auto text-muted-foreground [overflow-wrap:anywhere]" dir="auto">
              {path}
            </p>
          )}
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
            <>
              <div className="ide-name-field">
                {python ? (
                  <PythonIcon />
                ) : directory ? (
                  <FolderPlus size={16} />
                ) : (
                  <IdeFile path={path} />
                )}
                <input
                  ref={input}
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={zh ? "名称" : "Name"}
                  aria-label={zh ? "名称" : "Name"}
                  aria-controls={python ? list : undefined}
                  aria-activedescendant={python ? list + "-" + selected : undefined}
                  aria-invalid={!!error}
                  onKeyDown={(event) => {
                    if (!python || event.nativeEvent.isComposing) return;
                    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                      event.preventDefault();
                      setSelected(
                        (selected + (event.key === "ArrowDown" ? 1 : -1) + templates.length) %
                          templates.length,
                      );
                      setError("");
                    }
                  }}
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
                {stem && (
                  <button type="submit" aria-label={submit} title={submit + " (Enter)"} disabled={disabled}>
                    <CornerDownLeft size={15} />
                  </button>
                )}
              </div>
              {python && (
                <div id={list} role="listbox" aria-label={zh ? "文件类型" : "File type"}>
                  {templates.map((option, i) => (
                    <div
                      key={option}
                      role="option"
                      aria-selected={selected === i}
                      id={list + "-" + i}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setSelected(i);
                        setError("");
                        input.current?.focus();
                      }}
                      onDoubleClick={apply}
                    >
                      <PythonIcon />
                      {option}
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
          {affected?.busy && (
            <p role="status">{zh ? "等待文件保存完成…" : "Waiting for the file to finish saving…"}</p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
          {deleting ? (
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
                className="rounded bg-red-600 px-3 py-1 text-white disabled:opacity-50"
                disabled={disabled}
              >
                {submit}
              </button>
            </div>
          ) : null}
        </form>
      </DialogPopup>
    </Dialog>
  );
}
