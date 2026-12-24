//! Checks drag endpoints when a fast gesture exits a rendered message.
import { expect, it } from "vitest";
import { selectionEdge } from "./SentenceReview";

it("stops at the last visible character when released below the message", () => {
  expect(selectionEdge(350, {top: 120, bottom: 320})).toBe("end");
  expect(selectionEdge(100, {top: 120, bottom: 320})).toBe("start");
  expect(selectionEdge(220, {top: 120, bottom: 320})).toBeUndefined();
});
