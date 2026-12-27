//! Keep native row indexes bound to the snapshot that the user saw.
export function selectedItem<T extends { id: string }>(ids: string[], index: number, live: T[]) {
  if (!Number.isInteger(index) || index < 0 || index >= ids.length) return;
  return live.find(item => item.id === ids[index]);
}
