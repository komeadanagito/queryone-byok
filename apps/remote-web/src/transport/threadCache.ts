//! Limit cached conversations by both count and retained history.
export function threadCache<T extends {rows: readonly unknown[]}>(maxThreads: number, maxRows: number) {
  const entries = new Map<string, T>();
  let rows = 0;
  function remove(id: string) {
    rows -= entries.get(id)?.rows.length ?? 0;
    entries.delete(id);
  }
  return {
    set(id: string, entry: T) {
      remove(id);
      rows += entry.rows.length;
      entries.set(id, entry);
      // The next delta needs the latest complete snapshot even if it alone exceeds the budget.
      for (const key of entries.keys()) {
        if (entries.size === 1 || (rows <= maxRows && entries.size <= maxThreads)) break;
        remove(key);
      }
    },
    get(id: string) {
      const entry = entries.get(id);
      if (entry) {
        entries.delete(id);
        entries.set(id, entry);
      }
      return entry;
    },
    delete: remove,
    clear() {
      entries.clear();
      rows = 0;
    },
  };
}
