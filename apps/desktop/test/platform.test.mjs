//! Checks the host and embedded IDE agree on native space and keyboard labels.
import assert from "node:assert/strict";
import test from "node:test";
import { detectPlatform, platformProfile, shortcut } from "../../desktop-platform/index.ts";

for (const [os, start, end, modifier] of [
  ["macos", 80, 8, "⌘"],
  ["windows", 8, 112, "Ctrl+"],
  ["linux", 8, 112, "Ctrl+"],
]) {
  test(os + " keeps IDE tools clear of system controls and uses the host shortcuts", () => {
    const profile = platformProfile(os, true);
    assert.deepEqual(profile.ideInsets, { start, end });
    assert.equal(profile.windowButtons, os !== "macos");
    assert.equal(profile.windowBrand, os === "windows");
    assert.equal(profile.nativeSearch, os === "macos");
    assert.equal(profile.dockVisibility, os === "macos");
    for (const key of ["F", "K"]) assert.equal(shortcut(os, key), modifier + key);
  });
  test(os + " browser preview never invokes desktop facilities", () => {
    const profile = platformProfile(os, false);
    assert.equal(profile.native || profile.windowButtons || profile.nativeSearch || profile.dockVisibility, false);
    assert.equal(profile.previewLights, os === "macos");
  });
}

test("the embedded host takes precedence over a conflicting browser user agent", () => {
  assert.equal(detectPlatform("windows", "Macintosh"), "windows");
  assert.equal(detectPlatform("macos", "Windows NT"), "macos");
  assert.equal(detectPlatform(undefined, "Windows NT 10.0"), "windows");
  assert.equal(detectPlatform(undefined, "Macintosh"), "macos");
  assert.equal(detectPlatform("unknown", "X11 Linux"), "linux");
});
