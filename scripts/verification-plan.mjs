import { globSync } from "node:fs";
import { parseArgs } from "node:util";

const script = (name, ...args) => ({ label: name, command: "nub", args: ["run", name, ...args] });
const codeFile = (file) => /\.[cm]?[jt]sx?$/.test(file);
const formattable = (file) => /\.(?:[cm]?[jt]sx?|jsonc?|ya?ml|md|css|html)$/.test(file);
function owner(file) {
  return /^(src\/extensions\/[^/]+|src\/packages\/(?:pi\/)?[^/]+|scripts|setup)\//.exec(file)?.[1];
}

export function unqualifiedGlobalInputs(files) {
  return files.filter(
    (file) =>
      (!file.includes("/") && !/\.(?:md|txt)$/.test(file)) ||
      /^(?:\.github|nix|patches|tools)\//.test(file) ||
      (file.startsWith("src/packages/") && !codeFile(file)),
  );
}

export function additionalVerificationCommands(files) {
  const commands = new Set();
  for (const file of files) {
    if (file === "flake.lock" || file === "flake.nix" || file.startsWith("nix/")) {
      // A warm store can hide imports that fail on a fresh machine.
      commands.add(
        "nix flake check --no-build --all-systems --store dummy:// --no-update-lock-file --no-eval-cache --no-allow-import-from-derivation --abort-on-warn",
      );
    }
    if (file.startsWith("setup/") && file.endsWith(".sh")) commands.add("nub run test:setup");
    const extension = /^(src\/extensions\/[\w-]+)\/__tests__\/fixtures\//.exec(file)?.[1];
    if (extension) {
      commands.add(`nub run test:integration ${extension}`);
      commands.add(`nub run test:workflows ${extension}`);
    }
  }
  return [...commands];
}

export function fullVerificationPlan(args) {
  const {
    values: { prebuilt, "defer-workflows": deferWorkflows },
  } = parseArgs({
    args,
    options: { prebuilt: { type: "boolean" }, "defer-workflows": { type: "boolean" } },
  });
  if (deferWorkflows && !prebuilt) throw new Error("--defer-workflows requires --prebuilt");
  return [
    "format:check",
    "check:patterns",
    "check:skills",
    "check:dependencies",
    "licenses:check",
    "typecheck",
    "lint:type",
    prebuilt ? "verify:install" : "build",
    "test:setup",
    "test:unit",
    "test:integration",
    ...(!prebuilt ? ["verify:install"] : []),
    ...(!deferWorkflows ? ["test:workflows"] : []),
  ].map((name) => script(name));
}

export function changedVerificationPlan(change, { checksOnly = false, cwd = process.cwd() } = {}) {
  const steps = [];
  const select = (name, args, files) => {
    for (let offset = 0; offset < files.length; offset += 128) {
      steps.push(script(name, ...args, ...files.slice(offset, offset + 128)));
    }
  };
  const source = change.edited.filter(codeFile);
  const renames = (change.renames ?? []).filter(({ to }) => codeFile(to));
  // Renames change path-based policy; each checker decides applicability at the destination.
  const candidates = [...source, ...renames.map(({ to }) => to)];
  select("format:files", ["--check", "--"], change.edited.filter(formattable));
  for (const file of change.edited.filter(
    (file) => file.endsWith(".sh") || file.startsWith("setup/hooks/"),
  )) {
    steps.push({ label: "shell syntax", command: "bash", args: ["-n", file] });
  }
  select("check:patterns", [], candidates);
  if (
    change.files.some(
      (file) =>
        file.startsWith("skills/") ||
        file === "scripts/check-skills.mjs" ||
        file === "nix/guidance-artifacts.nix",
    )
  )
    steps.push(script("check:skills"));
  select("lint:changed", ["--"], candidates);
  if (!checksOnly) {
    // Vitest supplies reverse import analysis for source changes. Component suites
    // cover non-source inputs, but this heuristic cannot qualify every dynamic dependency.
    const owners = new Set(
      change.files
        .filter((file) => !codeFile(file))
        .map(owner)
        .filter(Boolean),
    );
    const suites = [...owners].flatMap((root) =>
      globSync([`${root}/__tests__/**/*.test.ts`, `${root}/__tests__/**/*.test.mjs`], { cwd }),
    );
    const inputs = [...new Set([...change.files.filter(codeFile), ...suites])].sort();
    if (inputs.length)
      steps.push(
        script(
          "test:unit",
          "related",
          "--maxWorkers=1",
          "--no-file-parallelism",
          "--bail=1",
          "--passWithNoTests",
          ...inputs.map((file) => `./${file}`),
        ),
      );
  }
  return steps;
}
