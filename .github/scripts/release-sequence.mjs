//! Validate desktop releases against the published channel, independent of local tags.
import { pathToFileURL } from "node:url";

function parse(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.([1-9]\d*))?$/.exec(version);
  return match && match.slice(1).map(value => Number(value ?? 0));
}

export function isNextVersion(latest, candidate) {
  const previous = latest.startsWith("v") && parse(latest.slice(1));
  const next = parse(candidate);
  if (!previous || !next) return false;
  const [major, minor, patch, beta] = previous;
  const [a, b, c, n] = next;
  if (beta) return a === major && b === minor && c === patch && (!n || n === beta + 1);
  return n <= 1 && (
    (a === major && b === minor && c === patch + 1) ||
    (a === major && b === minor + 1 && c === 0) ||
    (a === major + 1 && b === 0 && c === 0)
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , latest, version] = process.argv;
  if (!isNextVersion(latest, version)) {
    throw new Error(`Desktop version ${version} must follow GitHub Latest ${latest} without skipping versions`);
  }
}
