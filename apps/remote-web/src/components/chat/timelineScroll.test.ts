//! A small upward gesture must release follow mode before the next streaming update.
import { expect, it } from "vitest";
import { atTimelineEnd } from "./timelineScroll";

it("lets the reader move up a few pixels even during a response", () => {
  for (const gap of [2, 8, 48, 95]) {
    expect(atTimelineEnd({scrollHeight: 1200, clientHeight: 600, scrollTop: 600-gap})).toBe(false);
  }
});

it("resumes following at the bottom despite fractional pixels and WebKit overscroll", () => {
  for (const scrollTop of [599.5, 600, 610]) {
    expect(atTimelineEnd({scrollHeight: 1200, clientHeight: 600, scrollTop})).toBe(true);
  }
});
