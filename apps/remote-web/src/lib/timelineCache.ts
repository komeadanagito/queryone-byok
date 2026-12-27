//! Recompute only the turn affected by a changed transcript suffix.
import { groupTimelineRows, type TranscriptRow, type GroupedTimelineItem } from "./protocol";

export function timelineCache() {
  let previous: readonly TranscriptRow[] = [];
  let groups: GroupedTimelineItem[] = [];
  return (rows: readonly TranscriptRow[]) => {
    let start = 0;
    while (start < previous.length && previous[start] === rows[start]) start++;
    if (start === previous.length && start === rows.length) return groups;
    // A new plan can supersede a previous plan anywhere within this turn.
    while (start > 0 && rows[start]?.kind !== "human") start--;
    let keep = 0;
    for (let count = 0; count < start; keep++) count += groups[keep].rows.length;
    groups = groups.slice(0, keep).concat(groupTimelineRows(rows.slice(start)));
    previous = rows;
    return groups;
  };
}
