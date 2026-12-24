//! Groups gateway choices without merging equal labels across providers.
import type { MenuItemOption } from "~/lib/protocol";

export function modelGroups(items: MenuItemOption[], query: string) {
  const groups = new Map<string, MenuItemOption[]>();
  const term = query.trim().toLowerCase();
  for (const item of items) {
    const name = item.provider ?? "";
    if (term && ![name,item.name,item.label,item.id].some(v => v?.toLowerCase().includes(term))) continue;
    const group = groups.get(name);
    if (group) group.push(item);
    else groups.set(name,[item]);
  }
  return [...groups];
}
