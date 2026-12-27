//! Native selection must survive a live refresh without opening another project.
import { expect, test } from "vitest";
import { selectedItem } from "./nativeSearch";

test("a reordered list still opens the selected conversation", () => {
  const live = [{id:"second"}, {id:"first"}];
  expect(selectedItem(["first","second"], 0, live)).toBe(live[1]);
});
test("cancel, invalid results and removed conversations open nothing", () => {
  for (const index of [-1, 0, 1, 1.2]) {
    expect(selectedItem(["removed"], index, [{id:"other"}])).toBeUndefined();
  }
});
