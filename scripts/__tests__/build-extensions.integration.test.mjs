import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it, onTestFinished } from "vitest";

it("fails when a selected extension has no source entry", async () => {
  const root = await mkdtemp(join(tmpdir(), "pi-env-build-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const scripts = join(root, "scripts");
  await mkdir(scripts);
  for (const file of ["build-extensions.mjs", "extension-manifest.mjs", "node-policy.mjs"]) {
    await copyFile(new URL(`../${file}`, import.meta.url), join(scripts, file));
  }
  await symlink(
    fileURLToPath(new URL("../../node_modules", import.meta.url)),
    join(root, "node_modules"),
  );
  await writeFile(
    join(root, "package.json"),
    JSON.stringify({ pi: { extensions: ["extensions/missing", "extensions/present"] } }),
  );
  await writeFile(join(root, "pi-build.config.json"), "{}");
  await mkdir(join(root, "extensions/present"), { recursive: true });
  await writeFile(join(root, "extensions/present/index.ts"), "export default function () {}\n");

  const build = (...names) =>
    spawnSync(process.execPath, ["scripts/build-extensions.mjs", ...names], {
      cwd: root,
      encoding: "utf8",
    });
  const selected = build("present");
  expect(selected.status, selected.stderr).toBe(0);
  const all = build();
  expect(all.status, all.stderr).toBe(1);
  expect(all.stderr).toContain("missing source entry extensions/missing/index.ts");
});
