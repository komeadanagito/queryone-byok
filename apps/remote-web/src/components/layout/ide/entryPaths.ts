//! Resolves project tree selections and carries path changes through open folders and documents.
export type Entry = { path: string; directory: boolean };
export type ExistingEntryAction = ({ kind: "rename" | "delete" } & Entry);

export type EntryAction =
  | { kind: "file" | "directory"; folder: string }
  | ExistingEntryAction;

export function parentOf(path: string) {
  return path.substring(0, path.lastIndexOf("/"));
}

export function folderOf(entry: Entry) {
  return entry.directory ? entry.path : parentOf(entry.path);
}

export function includesPath(path: string, file: string) {
  return file === path || file.startsWith(path + "/");
}

export function replacePath(file: string, from: string, to: string) {
  if (!includesPath(from, file)) return file;
  return to && to + file.slice(from.length);
}

export function clipboardPath(root: string, path: string, relative: boolean) {
  const separator = /^(?:[a-z]:[\\/]|\\\\)/i.test(root) ? "\\" : "/";
  const absolute = path ? root.replace(/[\\/]+$/, "") + separator + path : root;
  return (relative ? path || "." : absolute).replaceAll("/", separator);
}
