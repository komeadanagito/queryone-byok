//! Enable signed Tauri bundles exclusively in the release checkout.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function enableUpdater(config) {
  if (!config.plugins?.updater?.pubkey) throw new Error("Missing desktop updater public key");
  config.bundle.createUpdaterArtifacts = true;
  return config;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = new URL("../../apps/desktop/src-tauri/tauri.conf.json", import.meta.url);
  const config = enableUpdater(JSON.parse(readFileSync(file, "utf8")));
  writeFileSync(file, JSON.stringify(config, null, 2) + "\n");
}
