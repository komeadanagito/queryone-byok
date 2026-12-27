//! Checks that switching dimensions never changes the underlying period.
import test from "node:test";
import assert from "node:assert/strict";
import { aggregate, hours } from "../src/features/home/overview/usageTotals.ts";
test("model totals include requests across all currencies", () => {
  const rows = [
    { model: "a", calls: 1, tokens: 20, currency: "USD", cost: 1 },
    { model: "a", calls: 1, tokens: 30, currency: "CNY", cost: 7 },
    { model: "b", calls: 2, tokens: 10, currency: null, cost: 0 },
  ];
  assert.deepEqual(aggregate(rows, (r) => r.model).get("a"), {
    calls: 2,
    tokens: 50,
  });
  assert.equal(aggregate(rows, (r) => r.model).get("b").tokens, 10);
});
test("hourly distribution folds local days and includes empty hours", () => {
  const data = hours(
    [
      { bucket_start_ms: new Date(2026, 3, 1, 8).getTime(), calls: 2 },
      { bucket_start_ms: new Date(2026, 3, 2, 8).getTime(), calls: 4 },
    ],
    "calls",
  );
  assert.equal(data.length, 24);
  assert.equal(data[8], 6);
  assert.equal(data[0], 0);
});
test("the 30-day view includes today and 29 previous calendar days", async () => {
  const { presetRange } =
    await import("../src/features/home/overview/presetRange.ts");
  assert.equal(
    presetRange("thirty", new Date(2026, 2, 31, 12)).startMs,
    new Date(2026, 2, 2).getTime(),
  );
});

test("overview and settings omit pricing controls and amounts", async () => {
  const { readFile } = await import("node:fs/promises");
  for (const path of [
    "home/overview/Dashboard.tsx",
    "settings/SettingsPage.tsx",
  ]) {
    const source = await readFile(
      new URL("../src/features/" + path, import.meta.url),
      "utf8",
    );
    assert.equal(
      /估算费用|t\("费用"|未定价|ModelPricesCard|money\.format/.test(source),
      false,
    );
  }
});

test("phone remote lists agents in sidebar order", async () => {
  const { readFile } = await import("node:fs/promises");
  const read = (path) =>
    readFile(new URL("../src/" + path, import.meta.url), "utf8");
  const labels = (text) =>
    [
      ...text.matchAll(
        /label: "(Grok Build|OpenCode|Claude Code|Codex|Antigravity)"/g,
      ),
    ].map((m) => m[1]);
  const sidebar = labels(await read("shell/AppLayout.tsx"));
  assert.equal(sidebar.length, 5);
  assert.deepEqual(
    labels(await read("features/remote/RemoteControlPage.tsx")),
    sidebar,
  );
});
