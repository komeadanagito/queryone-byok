//! Formats context counts without implying an unknown capacity.
export function tokens(n?: number) {
  if (n == null) return "—";
  return n >= 1000 ? Math.round(n / 100) / 10 + "K" : String(n);
}
export function contextLabel(used?: number, limit?: number) {
  const percent = limit && used != null ? ` (${Math.round(100 * used / limit)}%)` : "";
  return `${tokens(used)} / ${tokens(limit || undefined)}${percent}`;
}
