import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { expect, test } from "vitest";
import { runProcess } from "../../src/packages/process/platform.ts";
import { changedVerificationPlan, fullVerificationPlan } from "../verification-plan.mjs";

const repo = process.cwd();
const manifest = JSON.parse(await readFile(join(repo, "package.json"), "utf8"));
const env = {
  ...process.env,
  GITHUB_BASE_REF: "",
  GITHUB_ACTIONS: "",
  PI_ENV_HEAVYWEIGHT_LOCK_TOKEN: "",
};
const git = (cwd, ...args) =>
  execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], {
    cwd,
    stdio: "pipe",
  });
const complexSource = `export function complex(value: number) {\n${Array.from({ length: 14 }, (_, i) => `if (value === ${i}) return ${i};`).join("\n")}\nreturn -1;\n}\n`;
const format = (file) =>
  execFileSync(join(repo, "scripts/tool-node-run.sh"), [
    join(repo, "node_modules/oxfmt/bin/oxfmt"),
    "--threads=1",
    file,
  ]);

const it = test.extend({
  workspace: async ({}, use) => {
    const root = await mkdtemp(join(tmpdir(), "verification-"));
    try {
      await symlink(join(repo, "scripts"), join(root, "scripts"), "dir");
      await symlink(join(repo, "setup"), join(root, "setup"), "dir");
      await symlink(join(repo, "node_modules"), join(root, "node_modules"), "dir");
      await copyFile(join(repo, ".oxlintrc-sensors.json"), join(root, ".oxlintrc-sensors.json"));
      await copyFile(join(repo, ".eslintignore"), join(root, ".eslintignore"));
      await writeFile(
        join(root, "package.json"),
        JSON.stringify({ type: "module", engines: manifest.engines, scripts: manifest.scripts }),
      );
      await writeFile(join(root, ".gitignore"), "node_modules\n");
      for (const area of ["feature", "consumer", "unrelated"])
        await mkdir(join(root, `src/${area}`), { recursive: true });
      await writeFile(join(root, "src/feature/value.ts"), "export const value = 1;\n");
      await writeFile(join(root, "src/unrelated/complex.ts"), complexSource);
      git(root, "init", "-b", "main");
      git(root, "add", ".");
      git(root, "commit", "-m", "baseline");
      git(root, "checkout", "-b", "feature");
      const run = (script, args = []) =>
        Effect.runPromise(
          runProcess("nub", ["--no-env-file", "run", script, ...args], {
            cwd: root,
            env: { ...env, PI_ENV_REPO: root },
            timeoutMs: 40_000,
          }),
        );
      await use({ root, run, verify: (args = []) => run("verify", args) });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
});

test("selects no work for an empty delta and only formatting for documentation", () => {
  expect(changedVerificationPlan({ base: "main", files: [], edited: [] })).toEqual([]);
  expect(
    changedVerificationPlan({ base: "main", files: ["README.md"], edited: ["README.md"] }),
  ).toEqual([
    {
      label: "format:files",
      command: "nub",
      args: ["run", "format:files", "--check", "--", "README.md"],
    },
  ]);
});

it("lints the complete changed file without linting unchanged files", async ({ workspace }) => {
  // The complexity violation is already in the baseline; changing only the final
  // export proves the checker receives the whole file, not just added lines.
  const file = "src/feature/value.ts";
  await writeFile(join(workspace.root, file), complexSource);
  format(join(workspace.root, file));
  git(workspace.root, "add", file);
  git(workspace.root, "commit", "-m", "existing complexity violation");
  git(workspace.root, "branch", "-f", "main", "HEAD");
  await writeFile(
    join(workspace.root, file),
    `${await readFile(join(workspace.root, file), "utf8")}\nexport const extra = 1;\n`,
  );
  format(join(workspace.root, file));
  const result = await workspace.verify(["--checks-only"]);
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(1);
  expect(`${result.stdout}${result.stderr}`).toContain("complexity");
  expect(`${result.stdout}${result.stderr}`).not.toContain("src/unrelated/complex.ts");
});

it("checks source policy only on the delta, while explicit full policy also works without Git", async ({
  workspace,
}) => {
  await writeFile(
    join(workspace.root, "src/unrelated/policy.ts"),
    "const invalid = flow(operation);\n",
  );
  git(workspace.root, "add", "src/unrelated/policy.ts");
  git(workspace.root, "commit", "-m", "existing policy violation");
  git(workspace.root, "branch", "-f", "main", "HEAD");
  await writeFile(join(workspace.root, "src/feature/value.ts"), "export const value = 2;\n");
  const clean = await workspace.verify(["--checks-only"]);
  expect(clean.exitCode, `${clean.stdout}\n${clean.stderr}`).toBe(0);
  await writeFile(
    join(workspace.root, "src/feature/value.ts"),
    "const invalid = flow(operation);\n",
  );
  const rejected = await workspace.verify(["--checks-only"]);
  expect(rejected.exitCode).toBe(1);
  expect(rejected.stdout).toContain("flow(...) composition is not allowed");
  await rm(join(workspace.root, ".git"), { recursive: true, force: true });
  const full = await workspace.run("check:patterns");
  expect(full.exitCode).toBe(1);
  expect(full.stdout).toContain("src/unrelated/policy.ts");
});

it("preserves sensor exclusions and nonblocking advisory awaits", async ({ workspace }) => {
  await writeFile(join(workspace.root, "src/feature/ignored.test.ts"), complexSource);
  const source = join(workspace.root, "src/feature/value.ts");
  await writeFile(
    source,
    "export async function work(values: number[]) { for (const value of values) await Promise.resolve(value); }\n",
  );
  format(source);
  format(join(workspace.root, "src/feature/ignored.test.ts"));
  const advisory = execFileSync(
    join(repo, "scripts/tool-node-run.sh"),
    [
      join(repo, "node_modules/oxlint/bin/oxlint"),
      "-c",
      join(repo, ".oxlintrc-sensors.json"),
      "--threads=1",
      "--format",
      "json",
      source,
    ],
    { encoding: "utf8" },
  );
  expect(JSON.parse(advisory).diagnostics).toEqual([
    expect.objectContaining({ code: "eslint(no-await-in-loop)", severity: "warning" }),
  ]);
  const result = await workspace.verify(["--checks-only"]);
  expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
  const sensors = await workspace.run("sensors");
  expect(sensors.exitCode, `${sensors.stdout}\n${sensors.stderr}`).toBe(0);
});

it("never passes deleted rename paths to source checkers", async ({ workspace }) => {
  git(workspace.root, "mv", "src/feature/value.ts", "src/consumer/new name.ts");
  const result = await workspace.verify(["--list"]);
  expect(result.exitCode, result.stderr).toBe(0);
  const lines = result.stdout.split("\n");
  expect(
    lines.some(
      (line) => /format|lint:|patterns/.test(line) && line.includes("src/feature/value.ts"),
    ),
  ).toBe(false);
});

it("checks every changed shell script rather than treating later paths as arguments", async ({
  workspace,
}) => {
  await writeFile(join(workspace.root, "first.sh"), "#!/bin/bash\ntrue\n");
  await writeFile(join(workspace.root, "second.sh"), "#!/bin/bash\nif\n");
  const result = await workspace.verify(["--checks-only"]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("second.sh");
});

it("rejects unsupported full-run options before starting work", async ({ workspace }) => {
  const result = await workspace.run("verify:full", ["--list"]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("--list");
});

for (const exitCode of [7, 0]) {
  it(
    exitCode
      ? "propagates the supervised integration command's failure"
      : "runs full verification without Git metadata",
    async ({ workspace }) => {
      const marker = join(workspace.root, "integration-ran");
      const file = join(workspace.root, "package.json");
      const pkg = JSON.parse(await readFile(file, "utf8"));
      // Substitute only the expensive pipeline; keep the CLI, supervisor, lock,
      // and Nub script dispatch real. This does not qualify the pipeline's tools.
      const program = `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'ran'); process.exit(${exitCode});`;
      pkg.scripts["verify:integration"] = `node -e '${program.replaceAll("'", "'\\''")}'`;
      await writeFile(file, JSON.stringify(pkg));
      if (exitCode === 0) {
        await rm(join(workspace.root, ".git"), { recursive: true, force: true });
        const scoped = await workspace.verify(["--list"]);
        expect(scoped.exitCode).not.toBe(0);
      }
      const result = await workspace.run("verify:full");
      expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(exitCode);
      expect(await readFile(marker, "utf8")).toBe("ran");
    },
  );
}

test("defers only the workflow suite when explicitly qualifying prebuilt output", () => {
  const standalone = fullVerificationPlan(["--prebuilt"]);
  expect(standalone.at(-1)?.label).toBe("test:workflows");
  expect(fullVerificationPlan(["--prebuilt", "--defer-workflows"])).toEqual(
    standalone.slice(0, -1),
  );
  expect(() => fullVerificationPlan(["--defer-workflows"])).toThrow(
    "--defer-workflows requires --prebuilt",
  );
});

for (const { title, args, prebuilt } of [
  { title: "builds output for source qualification", args: [], prebuilt: false },
  {
    title: "defers workflows but still checks baked output for image qualification",
    args: ["--prebuilt", "--defer-workflows"],
    prebuilt: true,
  },
]) {
  it(title, async ({ workspace }) => {
    const file = join(workspace.root, "package.json");
    const pkg = JSON.parse(await readFile(file, "utf8"));
    const artifact = join(workspace.root, "artifact");
    const marker = join(workspace.root, "workflows-ran");
    await writeFile(artifact, "baked");
    for (const name of [
      "format:check",
      "check:patterns",
      "check:dependencies",
      "licenses:check",
      "typecheck",
      "lint:type",
      "test:setup",
      "test:unit",
      "test:integration",
    ]) {
      pkg.scripts[name] = ":";
    }
    pkg.scripts.build = `node -e 'require("node:fs").writeFileSync("artifact", "rebuilt")'`;
    pkg.scripts["verify:install"] =
      `node -e 'require("node:fs").copyFileSync("artifact", "verified-artifact")'`;
    pkg.scripts["test:workflows"] =
      `node -e 'require("node:fs").writeFileSync("workflows-ran", "yes")'`;
    await writeFile(file, JSON.stringify(pkg));
    const result = await workspace.run("verify:full", args);
    expect(result.exitCode, `${result.stdout}\n${result.stderr}`).toBe(0);
    expect(await readFile(artifact, "utf8")).toBe(prebuilt ? "baked" : "rebuilt");
    expect(await readFile(join(workspace.root, "verified-artifact"), "utf8")).toBe(
      prebuilt ? "baked" : "rebuilt",
    );
    if (prebuilt) {
      await expect(readFile(marker, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    } else {
      expect(await readFile(marker, "utf8")).toBe("yes");
    }
  });
}

it("fails clearly on an unknown base instead of fetching or widening the analysis", async ({
  workspace,
}) => {
  const result = await workspace.verify(["--base", "missing-base", "--list"]);
  expect(result.exitCode).not.toBe(0);
  expect(result.stderr).toContain("missing-base");
});
