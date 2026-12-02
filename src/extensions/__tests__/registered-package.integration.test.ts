import { execFile } from "node:child_process";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import * as TempDir from "../../packages/test-support/temp-dir";

const run = promisify(execFile);

it("loads the same selected Pi extension after setup migrates a saved package filter", async () => {
  const root = await TempDir.forTest("pi-env-package-layout-");
  const checkout = join(root, "checkout");
  const agentDir = join(root, "agent");
  const original = process.cwd();
  const extension = "src/extensions/general";
  await mkdir(join(checkout, extension), { recursive: true });
  await mkdir(agentDir);
  await cp(join(original, "package.json"), join(checkout, "package.json"));
  await cp(join(original, extension, "package.json"), join(checkout, extension, "package.json"));
  await cp(join(original, extension, "dist"), join(checkout, extension, "dist"), {
    recursive: true,
  });
  await symlink(join(original, "node_modules"), join(checkout, "node_modules"), "dir");

  const settingsPath = join(agentDir, "settings.json");
  await writeFile(
    settingsPath,
    JSON.stringify({
      packages: [{ source: checkout, extensions: ["extensions/general/dist/index.js"] }],
    }),
  );
  await run(process.execPath, ["setup/apply-managed-settings.mjs", settingsPath, checkout], {
    cwd: original,
    env: { ...process.env, HOME: root, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
  });

  const loader = new DefaultResourceLoader({
    cwd: checkout,
    agentDir,
    settingsManager: SettingsManager.create(checkout, agentDir, { projectTrusted: false }),
  });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  expect(errors).toEqual([]);
  expect(extensions.map((entry) => entry.path)).toEqual([
    join(checkout, extension, "dist/index.js"),
  ]);
});
