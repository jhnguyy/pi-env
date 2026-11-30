import { execFile } from "node:child_process";
import { cp, mkdir, realpath, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import { it } from "vitest";
import * as TempDir from "../../../src/testing/temp-dir";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../../", import.meta.url));

it("runs a rebundled web_fetch contract through a headless Durable host", async () => {
  const directory = await TempDir.forTest("web-fetch-package-");
  const checkout = join(directory, "build");
  const host = join(directory, "host");
  // A clean build prevents an old sidecar from hiding missing build configuration.
  const sourceOnly = (path: string) => !["dist", "__tests__"].includes(basename(path));
  await Promise.all(
    [
      "package.json",
      "pi-build.config.json",
      "scripts",
      "extensions/web-context",
      "extensions/_shared",
      "src",
    ].map((path) =>
      cp(join(repo, path), join(checkout, path), { recursive: true, filter: sourceOnly }),
    ),
  );
  await symlink(join(repo, "node_modules"), join(checkout, "node_modules"), "dir");
  await run(
    process.execPath,
    ["scripts/build-extensions.mjs", "web-context", "pi-durable-contract"],
    {
      cwd: checkout,
      timeout: 15_000,
    },
  );

  const installFile = async (source: string, target: string) => {
    const destination = join(host, "node_modules", target);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(checkout, source), destination);
  };
  const adapter = "extensions/_shared/dist/pi-durable-contract.js";
  await Promise.all([
    installFile("package.json", "pi-env/package.json"),
    installFile(adapter, `pi-env/${adapter}`),
    installFile("extensions/web-context/package.json", "@pi-env/web-context/package.json"),
    installFile("extensions/web-context/dist/contract.js", "@pi-env/web-context/dist/contract.js"),
  ]);
  const linkDependency = async (name: string) => {
    const target = join(host, "node_modules", name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(await realpath(join(repo, "node_modules", name)), target, "dir");
  };

  // Rebundle with only the contract's dependencies available, not the Coding Agent or Durable.
  await Promise.all(["effect", "typebox"].map(linkDependency));
  await build({
    stdin: {
      contents: `
        export { createWebFetchContract } from "@pi-env/web-context/contract";
        export { toDurableTool } from "pi-env/pi-durable-contract";
      `,
      resolveDir: host,
    },
    outfile: join(host, "plugin.cjs"),
    bundle: true,
    platform: "node",
    format: "cjs",
    logOverride: { "empty-import-meta": "error" },
  });

  await Promise.all(
    ["@earendil-works/pi-durable", "@earendil-works/pi-ai", "@earendil-works/chord"].map(
      linkDependency,
    ),
  );
  await build({
    entryPoints: [fileURLToPath(new URL("./fixtures/durable-host.ts", import.meta.url))],
    outfile: join(host, "probe.mjs"),
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
  });
  await run(process.execPath, ["probe.mjs"], {
    cwd: host,
    timeout: 15_000,
    env: {
      ...process.env,
      HOME: join(host, "home"),
      PI_CODING_AGENT_DIR: join(host, "agent"),
      NODE_PATH: "",
      NODE_OPTIONS: "",
    },
  });
}, 20_000);
