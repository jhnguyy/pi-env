#!/usr/bin/env node
import { minimumNodeVersion, readNodeRequirement, nodeVersionSatisfies } from "./node-policy.mjs";

try {
  const requirement = readNodeRequirement(process.argv[2] || process.cwd());
  if (!nodeVersionSatisfies(process.versions.node, minimumNodeVersion(requirement))) {
    console.error(`Node.js ${requirement} is required; found ${process.version}`);
    process.exitCode = 1;
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
}
