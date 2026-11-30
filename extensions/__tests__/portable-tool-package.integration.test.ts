import { execFile } from "node:child_process";
import { cp, mkdir, realpath, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { it } from "vitest";
import * as TempDir from "../../src/testing/temp-dir";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const timeout = 15_000;
const sourceOnly = (path: string) =>
  !["dist", "__tests__", "node_modules"].includes(basename(path));

const extensions = [
  { name: "notes", factory: "createNotesContract", dependencies: ["effect", "typebox"] },
  { name: "web-context", factory: "createWebFetchContract", dependencies: ["effect", "typebox"] },
  { name: "review", factory: "createReviewContract", dependencies: ["typebox"] },
  { name: "dev-tools", factory: "createHoverContract", dependencies: ["effect", "typebox"] },
];

it("rebundles and loads each built portable tool export without a host runtime", async () => {
  const directory = await TempDir.forTest("portable-tool-packages-");
  const checkout = join(directory, "build");
  const sources = extensions.map(({ name }) => `extensions/${name}`);
  const paths = ["package.json", "pi-build.config.json", "scripts", "extensions/_shared", "src"];

  // Build from source so a leftover artifact cannot hide missing build configuration.
  await mkdir(checkout);
  await Promise.all(
    [...paths, ...sources].map((path) =>
      cp(join(repo, path), join(checkout, path), { recursive: true, filter: sourceOnly }),
    ),
  );
  await symlink(join(repo, "node_modules"), join(checkout, "node_modules"), "dir");
  const targets = [...extensions.map(({ name }) => name), "pi-durable-contract"];
  await run(process.execPath, ["scripts/build-extensions.mjs", ...targets], {
    cwd: checkout,
    timeout,
  });

  const packages = [
    ...extensions.map(({ name, factory, dependencies }) => ({
      name,
      factory,
      source: `extensions/${name}`,
      packageName: `@pi-env/${name}`,
      entry: "dist/contract.js",
      subpath: "contract",
      dependencies,
    })),
    {
      name: "pi-durable-contract",
      factory: "toDurableTool",
      source: ".",
      packageName: "pi-env",
      entry: "extensions/_shared/dist/pi-durable-contract.js",
      subpath: "pi-durable-contract",
      dependencies: [],
    },
  ];
  await Promise.all(
    packages.map(async ({ name, factory, source, packageName, entry, subpath, dependencies }) => {
      const host = join(directory, name);
      const modules = join(host, "node_modules");
      const staged = join(modules, packageName);
      await mkdir(dirname(join(staged, entry)), { recursive: true });
      await Promise.all([
        cp(join(checkout, source, "package.json"), join(staged, "package.json")),
        cp(join(checkout, source, entry), join(staged, entry)),
        ...dependencies.map(async (dependency) => {
          await symlink(
            await realpath(join(repo, "node_modules", dependency)),
            join(modules, dependency),
            "dir",
          );
        }),
      ]);
      const specifier = `${packageName}/${subpath}`;
      const plugin = join(host, "plugin.cjs");
      await build({
        stdin: {
          contents: `
            import assert from "node:assert/strict";
            import { ${factory} as create } from ${JSON.stringify(specifier)};
            assert.equal(typeof create, "function", ${JSON.stringify(specifier)});
          `,
          resolveDir: host,
        },
        outfile: plugin,
        bundle: true,
        platform: "node",
        format: "cjs",
        logOverride: { "empty-import-meta": "error" },
      });
      await run(process.execPath, [plugin], {
        cwd: host,
        timeout,
        env: { ...process.env, HOME: join(host, "home"), NODE_PATH: "", NODE_OPTIONS: "" },
      });
    }),
  );
}, 20_000);
