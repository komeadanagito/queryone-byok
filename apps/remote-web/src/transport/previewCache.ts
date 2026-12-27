//! Bound retained thumbnail bytes per connection and share concurrent decodes.
export function previewCache(load: (id: string) => Promise<Blob>, budget = 8 * 1024 * 1024) {
  const ready = new Map<string, Blob>();
  const pending = new Map<string, Promise<Blob>>();
  let bytes = 0;
  return (id: string): Promise<Blob> => {
    const cached = ready.get(id);
    if (cached) {
      ready.delete(id);
      ready.set(id, cached);
      return Promise.resolve(cached);
    }
    const request = pending.get(id);
    if (request) return request;
    const next = load(id).then(blob => {
      if (blob.size && blob.size <= budget) {
        ready.set(id, blob);
        bytes += blob.size;
        for (const [key, old] of ready) {
          if (bytes <= budget && ready.size <= 64) break;
          ready.delete(key);
          bytes -= old.size;
        }
      }
      return blob;
    }).finally(() => pending.delete(id));
    pending.set(id, next);
    return next;
  };
}
