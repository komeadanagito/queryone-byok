//! Verifies project selection when the desktop opens the IDE.
import { expect, it } from "vitest";
import { ideProject } from "./ideLaunch";

it("prefers a dropped project over the current one and keeps an explicit file", () => {
  const query = new URLSearchParams("ide=1&project=%2Fnew+folder&file=a%23b.ts");
  expect(ideProject(query, "/old", ["/old"])).toEqual({ root: "/new folder", file: "a#b.ts" });
});

it("restores a local project or asks for a folder if only remote projects exist", () => {
  const query = new URLSearchParams("ide=1");
  expect(ideProject(query, "/last", ["/first", "/last"])?.root).toBe("/last");
  expect(ideProject(query, "ssh://host/app", ["ssh://host/app", "/local"])?.root).toBe("/local");
  expect(ideProject(query, undefined, [])?.root).toBeUndefined();
  expect(ideProject(new URLSearchParams("session=abc"), "/last", [])).toBeNull();
});
