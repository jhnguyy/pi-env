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
    ...extensionNames.map((name) => ({
      name: `${name}-no-cross-extension-imports`,
      severity: "error",
      comment: "Extensions may use packages but must not import another extension.",
      from: { path: `^${extensionRoot}/${escapeRegex(name)}/` },
      to: { path: `^${extensionRoot}/(?!${escapeRegex(name)}/)` },
    })),
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    exclude: {
      path: "(^|/)dist/|(^|/)__tests__/",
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
