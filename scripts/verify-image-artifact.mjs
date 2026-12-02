#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REQUIRED_FILES = [
  "THIRD_PARTY_LICENSES/manifest.json",
  "THIRD_PARTY_LICENSES/THIRD_PARTY_NOTICES.md",
  "THIRD_PARTY_LICENSES/SOURCE_CODE.md",
  "THIRD_PARTY_LICENSES/system/node-LICENSE.txt",
];

const REQUIRED_DIRECTORIES = ["src/extensions/dev-tools/dist"];

function requiredOutputIssues(root) {
  const missingFiles = REQUIRED_FILES.flatMap((path) => {
    const absolutePath = join(root, path);
    return !existsSync(absolutePath) || !statSync(absolutePath).isFile()
      ? [`required image file is missing: ${path}`]
      : [];
  });
  const missingDirectories = REQUIRED_DIRECTORIES.flatMap((path) => {
    const absolutePath = join(root, path);
    return !existsSync(absolutePath) || !statSync(absolutePath).isDirectory()
      ? [`required image directory is missing: ${path}`]
      : [];
  });
  return [...missingFiles, ...missingDirectories];
}

export function imageArtifactIssues(root) {
  return requiredOutputIssues(root);
}

function run(command, args, label) {
  const result = spawnSync(command, args, { encoding: "utf8", stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status}`);
  }
}

export function verifyImageArtifact(root) {
  const issues = imageArtifactIssues(root);
  if (process.getuid?.() === 0) issues.push("image must run as a non-root user");
  if (existsSync(join(root, ".git"))) issues.push("image must not distribute Git metadata");
  if (issues.length > 0) throw new Error(issues.join("\n"));

  accessSync(homedir(), constants.W_OK);
  run("node", ["--version"], "Node.js check");
  run("nub", ["--version"], "Nub check");
  run(
    process.execPath,
    [
      join(root, "scripts", "generate-license-bundle.mjs"),
      "--check",
      "--system-license",
      "node-LICENSE.txt=/usr/share/licenses/nodejs/LICENSE",
    ],
    "Image license compliance check",
  );
  run("nub", ["run", "verify:install"], "Image install readiness check");
}

function parseArgs(args) {
  let root = process.env.PI_ENV_HOME ?? "/opt/pi-env";
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg !== "--root") throw new Error(`Unknown argument: ${arg}`);
    index += 1;
    if (index >= args.length) throw new Error("Missing value for --root");
    root = args[index];
  }
  return { root: resolve(root) };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { root } = parseArgs(process.argv.slice(2));
    verifyImageArtifact(root);
    console.log("Image artifact contract passed.");
  } catch (cause) {
    console.error(cause instanceof Error ? cause.message : String(cause));
    process.exitCode = 1;
  }
}
