import { execFile } from "node:child_process";
import { cp, mkdir, realpath, symlink } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { build } from "esbuild";
import * as TempDir from "./temp-dir";

const run = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const timeout = 15_000;
const sourceOnly = (path: string) =>
  !["dist", "__tests__", "node_modules"].includes(basename(path));

export async function runPortableToolPackageFixture({
  extension,
  factory,
  fixture,
}: {
  extension: string;
  factory: string;
  fixture: URL;
}): Promise<void> {
  const directory = await TempDir.forTest(`${extension}-package-`);
  const checkout = join(directory, "build");
  const host = join(directory, "host");
  const source = `extensions/${extension}`;
  const packageName = `@pi-env/${extension}`;
  const adapter = "extensions/_shared/dist/pi-durable-contract.js";

  // Clean source and isolated package staging prevent checkout bundles or dependencies masking omissions.
  await mkdir(checkout);
  await Promise.all(
    ["package.json", "pi-build.config.json", "scripts", source, "extensions/_shared", "src"].map(
      (path) => cp(join(repo, path), join(checkout, path), { recursive: true, filter: sourceOnly }),
    ),
  );
  await symlink(join(repo, "node_modules"), join(checkout, "node_modules"), "dir");
  await run(process.execPath, ["scripts/build-extensions.mjs", extension, "pi-durable-contract"], {
    cwd: checkout,
    timeout,
  });

  const modules = join(host, "node_modules");
  const installFile = async (source: string, target: string) => {
    const destination = join(modules, target);
    await mkdir(dirname(destination), { recursive: true });
    await cp(join(checkout, source), destination);
  };
  const linkDependency = async (name: string) => {
    const target = join(modules, name);
    await mkdir(dirname(target), { recursive: true });
    await symlink(await realpath(join(repo, "node_modules", name)), target, "dir");
  };
  await Promise.all([
    installFile("package.json", "pi-env/package.json"),
    installFile(adapter, `pi-env/${adapter}`),
    installFile(`${source}/package.json`, `${packageName}/package.json`),
    installFile(`${source}/dist/contract.js`, `${packageName}/dist/contract.js`),
    ...["effect", "typebox"].map(linkDependency),
  ]);
  await build({
    stdin: {
      contents: `
        export { ${factory} as createContract } from ${JSON.stringify(`${packageName}/contract`)};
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

  // Only the probe gets the runtime; a plugin must rebundle without it.
  await Promise.all(
    ["@earendil-works/pi-durable", "@earendil-works/pi-ai", "@earendil-works/chord"].map(
      linkDependency,
    ),
  );
  const probe = join(host, "probe.mjs");
  await build({
    entryPoints: [fileURLToPath(fixture)],
    outfile: probe,
    bundle: true,
    platform: "node",
    format: "esm",
    packages: "external",
  });
  await run(process.execPath, [probe], {
    cwd: host,
    timeout,
    env: {
      ...process.env,
      HOME: join(host, "home"),
      PI_CODING_AGENT_DIR: join(host, "agent"),
      NODE_PATH: "",
      NODE_OPTIONS: "",
    },
  });
}
