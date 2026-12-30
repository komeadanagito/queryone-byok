//! Resolves the desktop IDE target without treating an SSH workspace as a local folder.
export function ideProject(query: URLSearchParams, current: string | undefined, projects: string[]) {
  if (query.get("ide") !== "1") return null;
  const local = (root: string) => !root.startsWith("ssh://");
  const dropped = query.get("project");
  const root = dropped || (current && local(current) ? current : projects.find(local));
  return { root, file: dropped ? query.get("file") : null };
}
