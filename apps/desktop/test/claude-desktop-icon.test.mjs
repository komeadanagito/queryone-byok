//! Ensures the Desktop status row uses a dedicated bundled app icon.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Claude Desktop has its own application artwork beside the label", () => {
  const page = new URL("../src/features/agents/AgentProviderPage.tsx", import.meta.url);
  const source = readFileSync(page, "utf8");
  const row = source.split(">Claude Desktop</span>")[0].split("<Card").at(-1);
  const name = row.match(/<img\s+src=\{(\w+)\}/)?.[1];
  assert.ok(name, "missing Desktop image");
  const asset = source.match(new RegExp(`import ${name} from "([^"]+\\.png)"`))?.[1];
  assert.ok(asset);
  const bytes = readFileSync(new URL(asset, page));
  assert.equal(bytes.toString("ascii", 1, 4), "PNG");
  assert.ok(bytes.readUInt32BE(16) >= 48);
});
