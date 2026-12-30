//! Check the published desktop channels before preparing a tag.
import {enableUpdater} from "./enable-updater.mjs";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import assert from "node:assert/strict";
test("both Mac installers can be published without an available Apple silicon runner", () => {
  const workflow = readFileSync(new URL("../workflows/release.yml", import.meta.url), "utf8").replaceAll("\r", "");
  for (const arch of ["aarch64", "x86_64"]) {
    const job = workflow.split(`- platform: macos-${arch}\n`)[1]?.split(/\n {0,10}\S/)[0];
    assert.ok(job, `release is missing macos-${arch}`);
    assert.match(job, /os: macos-\d+-intel\b/);
    assert.ok(job.includes(`--bundles app,dmg --target ${arch}-apple-darwin`));
    assert.ok(job.includes(`target: ${arch}-apple-darwin`));
  }
});

test("all desktop update channels are prepared before publication",()=>{
 const workflow=readFileSync(new URL("../workflows/release.yml",import.meta.url),"utf8");
 const config=JSON.parse(readFileSync(new URL("../../apps/desktop/src-tauri/tauri.conf.json",import.meta.url)));
 assert.match(workflow,/node .github\/scripts\/enable-updater.mjs/);
 assert.equal(enableUpdater(config).bundle.createUpdaterArtifacts,true);
 assert.ok(config.plugins.updater.pubkey);
 assert.match(workflow,/uploadUpdaterJson: true/);
 const prepare=workflow.split("gh release edit")[0];
 for(const name of ["portable-latest.json","latest.json","update.json"])assert.ok(prepare.includes("/"+name),name);
});

test("desktop releases cannot skip or reuse stable versions", async () => {
  const { isNextVersion } = await import("./release-sequence.mjs");
  assert.ok(isNextVersion("v1.0.4", "1.0.5"));
  assert.ok(isNextVersion("v1.0.4", "1.1.0"));
  assert.ok(isNextVersion("v1.0.4", "2.0.0"));
  for (const version of ["1.0.4", "1.0.3", "1.0.9", "1.2.0", "2.0.1"]) {
    assert.equal(isNextVersion("v1.0.4", version), false);
  }
  assert.ok(isNextVersion("v1.0.4", "1.0.5-beta.1"));
  assert.ok(isNextVersion("v1.0.5-beta.1", "1.0.5"));
  assert.ok(isNextVersion("v1.0.5-beta.1", "1.0.5-beta.2"));
  assert.equal(isNextVersion("v1.0.5-beta.1", "1.0.5-beta.3"), false);
});
