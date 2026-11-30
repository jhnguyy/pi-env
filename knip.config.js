import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  ExtensionRuntime,
  listExtensionDirs,
  loadExtensionManifest,
  relativeFromRepo,
} from "./scripts/extension-manifest.mjs";

const { extensions, extensionsDir, activeNames, libraries } = loadExtensionManifest();

export default {
  $schema: "https://unpkg.com/knip@6/schema.json",
  workspaces: {
    ".": {
      entry: [
        ...libraries.map(({ entry }) => entry),
        "scripts/analyze.ts",
        "scripts/analyze-bundle-worker.ts",
        "scripts/build-extensions.mjs",
        "scripts/hydrate.mjs",
        "scripts/collect-pi-release-evidence.mjs",
        "scripts/check-node-version.mjs",
        "scripts/check-patterns.js",
        "scripts/clean-extension-artifacts.mjs",
        "scripts/verify-install.mjs",
        "scripts/dev.mjs",
        "scripts/__tests__/lock-holder.mjs",
        "scripts/__tests__/fixtures/supervised-process-tree.ts",
        "scripts/__tests__/fixtures/supervised-descendant.ts",
        "scripts/__tests__/fixtures/heavyweight-workload.ts",
        "setup/__tests__/append-system.workflow.mjs",
        "setup/apply-managed-settings.mjs",
        "setup/configure.mjs",
        "setup/runtime.mjs",
        "vitest.config.ts",
      ],
      project: [
        "scripts/**/*.mjs",
        "scripts/**/*.ts",
        "src/**/*.ts",
        "setup/**/*.mjs",
        "extensions/**/*.ts",
        "skills/**/*.ts",
        "*.config.ts",
      ],
    },
    ...Object.fromEntries(
      extensions.map((extension) => [
        extension.packagePath,
        {
          entry: [
            ExtensionRuntime.SourceEntry,
            ...extension.sidecars.map((sidecar) => sidecar.entry),
          ],
          project: ["**/*.ts"],
        },
      ]),
    ),
  },
  ignore: [
    "extensions/**/dist/**",
    ...listExtensionDirs(extensionsDir)
      .filter((dir) => !activeNames.has(dir.name) && existsSync(join(dir.absPath, "package.json")))
      .map((dir) => `${relativeFromRepo(dir.absPath)}/**`),
  ],
  ignoreBinaries: ["scripts/node-run.sh", "scripts/tool-node-run.sh", "which"],
  ignoreDependencies: [
    "@earendil-works/pi-agent-core",
    "@earendil-works/pi-ai",
    "@earendil-works/pi-coding-agent",
    "@earendil-works/pi-tui",
    "bash-language-server",
    "dependency-cruiser",
    "knip",
    "oxfmt",
    "oxlint",
    "oxlint-tsgolint",
    "typebox",
    "typescript-language-server",
  ],
};
