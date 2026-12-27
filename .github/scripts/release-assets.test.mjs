//! Check the published desktop channels before preparing a tag.
import {enableUpdater} from "./enable-updater.mjs";
import {readFileSync} from "node:fs";
import {test} from "node:test";
import assert from "node:assert/strict";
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
