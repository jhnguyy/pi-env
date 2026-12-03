import { readFileSync } from "node:fs";
import { join } from "node:path";

export function readNodeRequirement(repo = process.cwd()) {
  return JSON.parse(readFileSync(join(repo, "package.json"), "utf8")).engines?.node ?? null;
}

export function minimumNodeVersion(requirement) {
  if (!requirement) return null;
  const match = requirement.match(/^>=\s*(\d+)\.(\d+)\.(\d+)$/);
  if (!match) throw new Error(`Unsupported package.json engines.node range: ${requirement}`);
  return match.slice(1).map(Number);
}

export function nodeVersionSatisfies(version, minimum) {
  if (!minimum) return true;
  const match = String(version).match(/^v?(\d+)\.(\d+)\.(\d+)$/);
  if (!match) return false;
  const actual = match.slice(1).map(Number);
  for (let index = 0; index < 3; index += 1) {
    if (actual[index] !== minimum[index]) return actual[index] > minimum[index];
  }
  return true;
}

export function esbuildNodeTarget(repo = process.cwd()) {
  const minimum = minimumNodeVersion(readNodeRequirement(repo));
  return minimum ? `node${minimum[0]}.${minimum[1]}` : "node24";
}
