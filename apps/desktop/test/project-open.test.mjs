//! The Finder must offer folders and files to the IDE without making it their default app.
import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";

test("the macOS bundle accepts both folder and file drops", () => {
  const plist = readFileSync(new URL("../src-tauri/Info.plist", import.meta.url), "utf8");
  for (const type of ["public.folder", "public.data", "Alternate"]) {
    assert.ok(plist.includes(`<string>${type}</string>`));
  }
});
