import { readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { pathToFileURL } from "node:url";

function readOptions(args) {
  const options = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const name = args[index];
    const value = args[index + 1];
    if (!name?.startsWith("--") || value === undefined) {
      throw new Error(`invalid argument near ${name ?? "end of command"}`);
    }
    options.set(name.slice(2), value);
  }
  return options;
}

function required(options, name) {
  const value = options.get(name)?.trim();
  if (!value) throw new Error(`--${name} is required`);
  return value;
}

export function generatePortableUpdate({
  version,
  repository,
  assetName,
  signature,
  macosArm64AssetName,
  macosAmd64AssetName,
}) {
  const normalizedVersion = version.replace(/^v/, "");
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(normalizedVersion)) {
    throw new Error(`invalid semantic version: ${normalizedVersion}`);
  }
  if (!/^[^/\s]+\/[^/\s]+$/.test(repository)) {
    throw new Error(`invalid GitHub repository: ${repository}`);
  }
  if (!assetName || basename(assetName) !== assetName) {
    throw new Error("asset name must be a file name");
  }

  const downloadUrl = (name) =>
    `https://github.com/${repository}/releases/download/v${normalizedVersion}/${encodeURIComponent(name)}`;

  const windows = {
    url: downloadUrl(assetName),
  };
  if (signature?.trim()) {
    windows.signature = signature.trim();
  }

  const platforms = {
    "windows-x86_64": windows,
  };
  if (macosArm64AssetName?.trim()) {
    const name = macosArm64AssetName.trim();
    if (basename(name) !== name) {
      throw new Error("macos arm64 asset name must be a file name");
    }
    platforms["darwin-aarch64"] = { url: downloadUrl(name) };
  }
  if (macosAmd64AssetName?.trim()) {
    const name = macosAmd64AssetName.trim();
    if (basename(name) !== name) {
      throw new Error("macos amd64 asset name must be a file name");
    }
    platforms["darwin-x86_64"] = { url: downloadUrl(name) };
  }

  return {
    version: normalizedVersion,
    notes: `QueryOne BYOK v${normalizedVersion}`,
    pub_date: new Date().toISOString(),
    platforms,
  };
}

async function main() {
  const options = readOptions(process.argv.slice(2));
  const version = required(options, "version");
  const repository = required(options, "repository");
  const asset = required(options, "asset");
  const signatureArg = options.get("signature")?.trim();
  const macosArm64Asset = options.get("macos-arm64-asset")?.trim();
  const macosAmd64Asset = options.get("macos-amd64-asset")?.trim();
  const output = resolve(required(options, "output"));
  const manifest = generatePortableUpdate({
    version,
    repository,
    assetName: basename(asset),
    signature: signatureArg ? await readFile(resolve(signatureArg), "utf8") : undefined,
    macosArm64AssetName: macosArm64Asset ? basename(macosArm64Asset) : undefined,
    macosAmd64AssetName: macosAmd64Asset ? basename(macosAmd64Asset) : undefined,
  });
  await writeFile(output, `${JSON.stringify(manifest, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
