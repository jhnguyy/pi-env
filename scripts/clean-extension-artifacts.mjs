#!/usr/bin/env node
// clean-extension-artifacts.mjs — remove generated extension bundles and empty stale extension dirs.
import { existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  ExtensionRuntime,
  listExtensionDirs,
  loadExtensionManifest,
  relativeFromRepo,
} from "./extension-manifest.mjs";

const { extensionsDir, activeNames, libraries, libraryOutputDirs } = loadExtensionManifest();
const staleOnly = process.argv.includes("--stale-only");
let removed = 0;

if (!staleOnly) {
  for (const { absOutfile } of libraries) {
    if (!existsSync(absOutfile)) continue;
    rmSync(absOutfile);
    console.log(`removed ${relativeFromRepo(absOutfile)}`);
    removed += 1;
  }
}

for (const dir of listExtensionDirs(extensionsDir)) {
  const dist = join(dir.absPath, "dist");
  if (
    staleOnly &&
    (activeNames.has(dir.name) ||
      libraryOutputDirs.has(dist) ||
      existsSync(join(dir.absPath, ExtensionRuntime.SourceEntry)))
  )
    continue;
  if (existsSync(dist)) {
    rmSync(dist, { recursive: true, force: true });
    console.log(`removed ${relativeFromRepo(dist)}`);
    removed += 1;
  }

  const remaining = readdirSync(dir.absPath);
  if (!dir.name.startsWith("_") && remaining.length === 0) {
    rmSync(dir.absPath, { recursive: true, force: true });
    console.log(`removed empty ${relativeFromRepo(dir.absPath)}`);
  }
}

if (removed === 0) {
  console.log("No extension build artifacts found.");
}
