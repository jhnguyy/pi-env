#!/usr/bin/env node
// build-extensions.mjs — Compile each package-registered extension to single-file Node ESM bundles.
import { build } from "esbuild";
import { loadExtensionManifest, relativeFromRepo } from "./extension-manifest.mjs";
import { esbuildNodeTarget } from "./node-policy.mjs";

const { config, extensions, libraries, repoRoot } = loadExtensionManifest();
const targets = [...extensions, ...libraries];
const requestedNames = new Set(process.argv.slice(2));
const unknownNames = [...requestedNames].filter(
  (name) => !targets.some((target) => target.name === name),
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

async function buildFile({ absEntry, absOutfile, banner = true }) {
  await build({
    ...common,
    entryPoints: [absEntry],
    outfile: absOutfile,
    banner: banner ? common.banner : undefined,
  });
}

/* oxlint-disable no-await-in-loop -- Serial builds bound peak memory. */
for (const target of targets.filter(selected)) {
  if (target.hasSourceEntry === false) {
    console.error(
      `  FAIL  ${target.name}: missing source entry ${relativeFromRepo(target.sourceEntry, repoRoot)}`,
    );
    fail += 1;
    continue;
  }
  try {
    for (const artifact of target.artifacts ?? [target]) await buildFile(artifact);
    console.log(`  built ${target.name}`);
    ok += 1;
  } catch (error) {
    console.error(`  FAIL  ${target.name}`);
    if (error?.errors) {
      for (const e of error.errors) console.error(e.text ?? String(e));
    } else {
      console.error(error instanceof Error ? error.message : String(error));
    }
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
