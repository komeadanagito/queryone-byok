//! Checks context totals shown on hover.
import { expect, test } from "vitest";
import { contextLabel } from "./context";
test("uses the current window and leaves unavailable limits unknown", () => {
  expect(contextLabel(109400,400000)).toBe("109.4K / 400K (27%)");
  expect(contextLabel(109400,0)).toBe("109.4K / —");
  expect(contextLabel(undefined,400000)).toBe("— / 400K");
});
