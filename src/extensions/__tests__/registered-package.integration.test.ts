import { execFile } from "node:child_process";
import { cp, mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { DefaultResourceLoader, SettingsManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import * as TempDir from "../../packages/test-support/temp-dir";

const run = promisify(execFile);

it.each([
  { scenario: "migrates a saved filter in a relocated checkout", linked: false },
  { scenario: "preserves a saved filter when a linked worktree moves first", linked: true },
])("loads the selected Pi extension when setup $scenario", async ({ linked }) => {
  const root = await TempDir.forTest("pi-env-package-layout-");
  const checkout = join(root, "checkout");
  const agentDir = join(root, "agent");
  const original = process.cwd();
  const relocated = "src/extensions/general";
  const legacy = "extensions/general";
  const extension = linked ? legacy : relocated;
  const setupCheckout = linked ? join(root, "worktree") : checkout;
  await mkdir(join(checkout, extension), { recursive: true });
  await mkdir(agentDir);
  const manifest = (entry: string) => JSON.stringify({ pi: { extensions: [entry] } });
  await writeFile(join(checkout, "package.json"), manifest(extension));
  if (linked) {
    const git = (args: string[]) => run("git", ["-C", checkout, ...args]);
    await git(["init", "-q"]);
    await git(["add", "package.json"]);
    await git([
      "-c",
      "user.name=pi-env test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "core.hooksPath=/dev/null",
      "commit",
      "-qm",
      "legacy layout",
    ]);
    await git(["worktree", "add", "-q", "--detach", setupCheckout]);
    await writeFile(join(setupCheckout, "package.json"), manifest(relocated));
  }
  await cp(join(original, relocated, "package.json"), join(checkout, extension, "package.json"));
  await cp(join(original, relocated, "dist"), join(checkout, extension, "dist"), {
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
  await run(process.execPath, ["setup/apply-managed-settings.mjs", settingsPath, setupCheckout], {
    cwd: original,
    env: { ...process.env, HOME: root, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" },
  });

  const loader = new DefaultResourceLoader({
    cwd: setupCheckout,
    agentDir,
    settingsManager: SettingsManager.create(setupCheckout, agentDir, { projectTrusted: false }),
  });
  await loader.reload();
  const { extensions, errors } = loader.getExtensions();
  expect(errors).toEqual([]);
  expect(extensions.map((entry) => entry.path)).toEqual([
    join(checkout, extension, "dist/index.js"),
  ]);
});
