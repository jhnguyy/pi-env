const { readdirSync, statSync } = require("node:fs");
const { join } = require("node:path");

const extensionRoot = "src/extensions";
const extensionNames = readdirSync(extensionRoot)
  .filter((name) => name !== "__tests__")
  .filter((name) => statSync(join(extensionRoot, name)).isDirectory())
  .sort();

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

module.exports = {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment:
        "Circular dependencies make module initialization order implicit and can expose partially initialized exports.",
      from: {},
      to: { circular: true },
    },
    {
      name: "no-extension-imports-from-packages-or-roam",
      severity: "error",
      from: { path: "^src/(packages|roam)/" },
      to: { path: `^${extensionRoot}/` },
    },
    {
      name: "no-roam-imports-from-packages-or-extensions",
      severity: "error",
      from: { path: "^src/(packages|extensions)/" },
      to: { path: "^src/roam/" },
    },
    {
      name: "standalone-notes",
      severity: "error",
      comment: "Roam runs the Notes server and reader with Node alone, outside the checkout.",
      from: { path: "^src/(packages|roam)/notes/" },
      to: { pathNot: "^src/(packages|roam)/notes/", dependencyTypesNot: ["core"] },
    },
    ...extensionNames.map((name) => ({
      name: `${name}-no-cross-extension-imports`,
      severity: "error",
      comment: "Extensions may use packages but must not import another extension.",
      from: { path: `^${extensionRoot}/${escapeRegex(name)}/` },
      to: { path: `^${extensionRoot}/(?!${escapeRegex(name)}/)` },
    })),
  ],
  options: {
    // Keep imports of built entry points (including the Pi SDK) visible without scanning bundles.
    doNotFollow: {
      path: "node_modules|(^|/)dist/",
    },
    exclude: {
      path: "(^|/)__tests__/",
    },
    tsPreCompilationDeps: true,
    combinedDependencies: true,
    enhancedResolveOptions: {
      extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};
