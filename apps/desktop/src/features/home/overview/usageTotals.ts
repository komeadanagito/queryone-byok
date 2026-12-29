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

export function weekUsage(rows: OverviewBucket[], metric: Metric) {
  const cells: number[] = Array(168).fill(0),
    days: number[] = Array(7).fill(0);
  let work = 0,
    night = 0,
    total = 0;
  for (const row of rows) {
    const d = new Date(row.bucket_start_ms),
      day = (d.getDay() + 6) % 7,
      h = d.getHours(),
      v = amount(row, metric);
    cells[day * 24 + h] += v;
    days[day] += v;
    total += v;
    if (day < 5 && h >= 9 && h < 18) work += v;
    if (h < 6) night += v;
  }
  return { cells, days, work, night, total };
}

export function dailyUsage(values: number[]) {
  let current = 0,
    longest = 0,
    active = 0,
    total = 0,
    best = -1,
    span = 0;
  values.forEach((v, i) => {
    current = v ? current + 1 : 0;
    longest = Math.max(current, longest);
    if (!v) return;
    if (!active) span = values.length - i;
    if (best < 0 || v > values[best]) best = i;
    active++;
    total += v;
  });
  return {
    active,
    span,
    average: total / (active || 1),
    best,
    longest,
    current,
  };
}
