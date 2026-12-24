import assert from "node:assert/strict";
import test from "node:test";
import { generatePortableUpdate } from "./generate-portable-update.mjs";

test("generates a Windows and macOS portable updater manifest without requiring a signature", () => {
  const manifest = generatePortableUpdate({
    version: "v1.0.0",
    repository: "komeadanagito/queryone-byok",
    assetName: "queryone-byok-1.0.0-windows-amd64.zip",
    macosArm64AssetName: "QueryOne-Byok_1.0.0_aarch64.dmg",
    macosAmd64AssetName: "QueryOne-Byok_1.0.0_x64.dmg",
  });

  assert.equal(manifest.version, "1.0.0");
  assert.equal(manifest.notes, "QueryOne BYOK v1.0.0");
  assert.deepEqual(Object.keys(manifest.platforms), [
    "windows-x86_64",
    "darwin-aarch64",
    "darwin-x86_64",
  ]);
  assert.equal(manifest.platforms["windows-x86_64"].signature, undefined);
  assert.equal(
    manifest.platforms["windows-x86_64"].url,
    "https://github.com/komeadanagito/queryone-byok/releases/download/v1.0.0/queryone-byok-1.0.0-windows-amd64.zip",
  );
  assert.equal(
    manifest.platforms["darwin-aarch64"].url,
    "https://github.com/komeadanagito/queryone-byok/releases/download/v1.0.0/QueryOne-Byok_1.0.0_aarch64.dmg",
  );
  assert.equal(
    manifest.platforms["darwin-x86_64"].url,
    "https://github.com/komeadanagito/queryone-byok/releases/download/v1.0.0/QueryOne-Byok_1.0.0_x64.dmg",
  );
});

test("rejects invalid inputs", () => {
  assert.throws(() => generatePortableUpdate({
    version: "latest",
    repository: "owner/repository",
    assetName: "update.zip",
  }), /semantic version/);
  assert.throws(() => generatePortableUpdate({
    version: "1.2.3",
    repository: "owner/repository",
    assetName: "../update.zip",
  }), /file name/);
});
