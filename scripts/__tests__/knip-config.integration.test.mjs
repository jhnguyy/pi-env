import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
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
    await mkdir(join(root, "plugins", name), { recursive: true });
    await writeFile(join(root, "plugins", name, "index.ts"), "");
    if (name !== "_shared") {
      await writeFile(join(root, "plugins", name, "package.json"), JSON.stringify({ name }));
    }
  }
  await writeFile(join(root, "scripts/dev.mjs"), "import '../plugins/_shared/index.ts';\n");
  await writeFile(join(root, "scripts/orphan.mjs"), "export const unused = true;\n");
  await writeFile(join(root, "plugins/alpha/worker.ts"), "console.log('worker');\n");
  await writeFile(join(root, "plugins/alpha/orphan.ts"), "export const unused = true;\n");
  await writeFile(join(root, "plugins/browser/manual.ts"), "console.log('manual');\n");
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
      JSON.stringify({ extensionsDir: "plugins", sidecars }),
    );
  };
  const load = async (revision) =>
    (await import(`${pathToFileURL(join(root, "knip.config.js")).href}?${revision}`)).default;

  await configure(["plugins/alpha"], {
    alpha: [{ entry: "worker.ts", outfile: "dist/worker.js" }],
  });
  const initial = await load(1);
  expect(initial.workspaces["plugins/alpha"].entry).toEqual(["index.ts", "worker.ts"]);
  expect(initial.workspaces["plugins/browser"]).toBeUndefined();
  expect(scan()).toEqual(["plugins/alpha/orphan.ts", "scripts/orphan.mjs"]);
  expect(initial.ignore).toContain("plugins/browser/**");
  expect(initial.ignore).not.toContain("plugins/alpha/**");
  expect(initial.ignore).not.toContain("plugins/_shared/**");

  await configure(["plugins/browser"], {
    browser: [{ entry: "manual.ts", outfile: "dist/manual.js" }],
  });
  const updated = await load(2);
  expect(updated.workspaces["plugins/browser"].entry).toEqual(["index.ts", "manual.ts"]);
  expect(updated.workspaces["plugins/alpha"]).toBeUndefined();
  expect(scan()).toEqual(["scripts/orphan.mjs"]);
  expect(updated.ignore).toContain("plugins/alpha/**");
  expect(updated.ignore).not.toContain("plugins/browser/**");
  expect(updated.ignore).not.toContain("plugins/_shared/**");
});
