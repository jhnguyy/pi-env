#!/usr/bin/env node
// build-extensions.mjs — Compile each package-registered extension to single-file Node ESM bundles.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { build } from "esbuild";
import { loadExtensionManifest, relativeFromRepo } from "./extension-manifest.mjs";
import { esbuildNodeTarget } from "./node-policy.mjs";

const { config, extensions, libraries, repoRoot } = loadExtensionManifest();
const requestedNames = new Set(process.argv.slice(2));
const unknownNames = [...requestedNames].filter(
  (name) => ![...extensions, ...libraries].some((artifact) => artifact.name === name),
);
if (unknownNames.length > 0) {
  console.error(`Unknown extension name(s): ${unknownNames.join(", ")}`);
  process.exit(2);
}
const selected = ({ name }) => requestedNames.size === 0 || requestedNames.has(name);
const common = {
  bundle: true,
  format: "esm",
  platform: "node",
  target: esbuildNodeTarget(),
  sourcemap: false,
  legalComments: "eof",
  external: config.externals ?? [],
  logLevel: "silent",
  banner: {
    js: "import { createRequire as __piCreateRequire } from 'node:module'; import { fileURLToPath as __piFileURLToPath } from 'node:url'; import { dirname as __piDirname } from 'node:path'; const require = __piCreateRequire(import.meta.url); const __filename = __piFileURLToPath(import.meta.url); const __dirname = __piDirname(__filename);",
  },
};
let ok = 0;
let fail = 0;

async function buildFile(entry, outfile, { banner = true } = {}) {
  await build({
    ...common,
    entryPoints: [entry],
    outfile,
    banner: banner ? common.banner : undefined,
  });
}

/* oxlint-disable no-await-in-loop -- Serial builds bound peak memory. */
for (const ext of extensions.filter(selected)) {
  const outdir = join(ext.absPath, "dist");
  if (!ext.hasSourceEntry) {
    console.error(
      `  FAIL  ${ext.name}: missing source entry ${relativeFromRepo(ext.sourceEntry, repoRoot)}`,
    );
    fail += 1;
    continue;
  }
  mkdirSync(outdir, { recursive: true });
  try {
    await buildFile(ext.sourceEntry, ext.bundleEntry);
    for (const sidecar of ext.sidecars) {
      await buildFile(sidecar.absEntry, sidecar.absOutfile, sidecar);
    }
    console.log(`  built ${ext.name}`);
    ok += 1;
  } catch (err) {
    console.error(`  FAIL  ${ext.name}`);
    if (err?.errors) {
      for (const e of err.errors) console.error(e.text ?? String(e));
    } else {
      console.error(err instanceof Error ? err.message : String(err));
    }
    fail += 1;
  }
}
for (const library of libraries.filter(selected)) {
  try {
    await buildFile(library.absEntry, library.absOutfile, library);
    console.log(`  built ${library.name}`);
    ok += 1;
  } catch (error) {
    console.error(
      `  FAIL  ${library.name}: ${error instanceof Error ? error.message : String(error)}`,
    );
    fail += 1;
  }
}
/* oxlint-enable no-await-in-loop */
console.log("");
if (fail === 0) {
  console.log(`All ${ok} targets built successfully.`);
} else {
  console.error(`${ok} built, ${fail} failed.`);
  process.exit(1);
}
