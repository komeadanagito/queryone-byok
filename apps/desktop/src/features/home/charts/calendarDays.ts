//! Maps the annual Rust overview into UTC calendar cells.
import type { OverviewBucket } from "../../../shared/api";

const CALENDAR_DAYS = 365;
const DAY_MS = 24 * 60 * 60_000;

export function calendarDays(series: OverviewBucket[], endMs: number) {
  const totals = new Map<string, { tokens: number; calls: number }>();
  for (const bucket of series) {
    const date = new Date(bucket.bucket_start_ms).toISOString().slice(0, 10);
    const tokens =
      bucket.input_tokens +
      bucket.cache_read_tokens +
      bucket.cache_write_tokens +
      bucket.output_tokens;
    const prev = totals.get(date);
    totals.set(date, {
      tokens: (prev?.tokens ?? 0) + tokens,
      calls: (prev?.calls ?? 0) + bucket.calls,
    });
  }
  const lastDay = new Date(Math.max(0, endMs - 1));
  lastDay.setUTCHours(0, 0, 0, 0);
  const firstDayMs = lastDay.getTime() - (CALENDAR_DAYS - 1) * DAY_MS;
  return Array.from({ length: CALENDAR_DAYS }, (_, offset) => {
    const date = new Date(firstDayMs + offset * DAY_MS)
      .toISOString()
      .slice(0, 10);
    return { date, ...(totals.get(date) ?? { tokens: 0, calls: 0 }) };
  });
}

export function cellPaint(
  previous: number,
  next: number,
  reducedMotion: boolean,
) {
  if (previous === next) return "keep";
  return reducedMotion ? "snap" : "animate";
}
