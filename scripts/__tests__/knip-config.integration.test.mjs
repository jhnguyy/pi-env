import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";

it("follows extension activation and sidecar changes without ignoring shared source", async () => {
  const root = await mkdtemp(join(tmpdir(), "knip config-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "scripts"));
  await copyFile(new URL("../../knip.config.js", import.meta.url), join(root, "knip.config.js"));
  await copyFile(
    new URL("../extension-manifest.mjs", import.meta.url),
    join(root, "scripts/extension-manifest.mjs"),
  );
  for (const name of ["alpha", "browser", "_shared"]) {
    const directory = join(root, "src/extensions", name);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "index.ts"), "");
    await writeFile(join(directory, "orphan.ts"), "export const unused = true;\n");
    if (name !== "_shared") {
      await writeFile(join(directory, "package.json"), JSON.stringify({ name }));
    }
  }
  await writeFile(join(root, "scripts/dev.mjs"), "import '../src/extensions/_shared/index.ts';\n");
  await writeFile(join(root, "scripts/orphan.mjs"), "export const unused = true;\n");
  await writeFile(join(root, "src/extensions/alpha/worker.ts"), "console.log('worker');\n");
  await writeFile(join(root, "src/extensions/browser/manual.ts"), "console.log('manual');\n");
  const scan = () =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          fileURLToPath(new URL("../../node_modules/knip/bin/knip.js", import.meta.url)),
          "--directory",
          root,
          "--reporter",
          "json",
          "--include",
          "files",
          "--no-progress",
          "--no-config-hints",
          "--no-exit-code",
        ],
        { cwd: root, encoding: "utf8" },
      ),
    )
      .issues.filter((issue) => issue.files?.length)
      .map((issue) => issue.file)
      .sort();
  const configure = async (active, sidecars) => {
    await writeFile(
      join(root, "package.json"),
      JSON.stringify({ type: "module", workspaces: active, pi: { extensions: active } }),
    );
    await writeFile(
      join(root, "pi-build.config.json"),
      JSON.stringify({ extensionsDir: "src/extensions", sidecars }),
    );
  };
  await configure(["src/extensions/alpha"], {
    alpha: [{ entry: "worker.ts", outfile: "dist/worker.js" }],
  });
  expect(scan()).toEqual([
    "scripts/orphan.mjs",
    "src/extensions/_shared/orphan.ts",
    "src/extensions/alpha/orphan.ts",
  ]);

  await configure(["src/extensions/browser"], {
    browser: [{ entry: "manual.ts", outfile: "dist/manual.js" }],
  });
  expect(scan()).toEqual([
    "scripts/orphan.mjs",
    "src/extensions/_shared/orphan.ts",
    "src/extensions/browser/orphan.ts",
  ]);
});
