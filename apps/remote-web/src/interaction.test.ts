//! Verifies that quick taps rebound visibly without stretching wide rows.
import { expect, it } from "vitest";
import { rebound } from "../../desktop/src/shared/motion/interaction";

it("compresses, overshoots, and settles after even a short tap", () => {
  const frames = rebound(28, 28);
  expect(frames[0][1]).toBeLessThan(0.9);
  expect(Math.max(...frames.map(([, y]) => y))).toBeGreaterThan(1.04);
  expect(frames.at(-1)).toEqual([1, 1]);
});

it("keeps wide rows stable while the height springs back", () => {
  for (const [x, y] of rebound(1000, 40)) {
    expect(Math.abs(x - 1) * 1000).toBeLessThan(6);
    expect(y).toBeGreaterThan(0.8);
  }
});

it("samples the same 600ms rebound at 120 Hz and 60 Hz boundaries",()=>{
 const frames=rebound(28,28);
 expect(frames).toHaveLength(73);
 expect(frames.filter((_,i)=>i%2===0)).toHaveLength(37);
});
