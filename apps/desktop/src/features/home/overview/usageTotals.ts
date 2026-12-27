//! Groups actual usage by dashboard dimension.
import type { OverviewBucket, UsageGroup } from "../../../shared/api";
export type Metric = "tokens" | "calls";
export function aggregate<T>(rows: UsageGroup[], key: (r: UsageGroup) => T) {
  const result = new Map<T, { tokens: number; calls: number }>();
  for (const row of rows) {
    const id = key(row);
    const group = result.get(id) ?? {
      tokens: 0,
      calls: 0,
    };
    group.tokens += row.tokens;
    group.calls += row.calls;
    result.set(id, group);
  }
  return result;
}
export function amount(row: OverviewBucket, metric: Metric) {
  if (metric === "calls") return row.calls;
  return (
    row.input_tokens +
    row.cache_read_tokens +
    row.cache_write_tokens +
    row.output_tokens
  );
}
export function hours(rows: OverviewBucket[], metric: Metric) {
  const totals: number[] = Array(24).fill(0);
  for (const row of rows)
    totals[new Date(row.bucket_start_ms).getHours()] += amount(row, metric);
  return totals;
}
