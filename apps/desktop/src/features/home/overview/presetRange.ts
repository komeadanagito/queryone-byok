//! Calculates dashboard time ranges in the user's local time.
import type { OverviewRangePreset } from "./OverviewTimeRangeFilter";

export type TimeRange = { startMs: number; endMs: number };

export function presetRange(
  preset: Exclude<OverviewRangePreset, "custom">,
  now = new Date(),
): TimeRange {
  const endMs = now.getTime();
  if (preset === "today") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    return { startMs: start.getTime(), endMs };
  }
  if (preset === "thirty" || preset === "week") {
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    start.setDate(start.getDate() - (preset === "thirty" ? 29 : 6));
    return { startMs: start.getTime(), endMs };
  }
  if (preset === "month") {
    const start = new Date(now);
    start.setDate(0);
    start.setDate(Math.min(now.getDate(), start.getDate()));
    return { startMs: start.getTime(), endMs };
  }
  const duration = preset === "ten-minutes" ? 10 * 60_000 : 60 * 60_000;
  return { startMs: now.getTime() - duration, endMs };
}
