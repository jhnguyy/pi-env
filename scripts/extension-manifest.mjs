import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, posix, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const repoRoot = dirname(dirname(fileURLToPath(import.meta.url)));

export const ExtensionRuntime = Object.freeze({
  SourceEntry: "index.ts",
  PackageRuntimeEntry: "./dist/index.js",
});

const DEFAULT_DISABLED_EXTENSIONS = Object.freeze(["playwright-client"]);

function loadJson(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}

function normalizePackagePath(path) {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
}

function packageRegistration(root, path) {
  const packagePath = normalizePackagePath(path);
  const absPath = join(root, packagePath);
  const packageJson = join(absPath, "package.json");
  return { packagePath, absPath, packageJson, hasPackageJson: existsSync(packageJson) };
}

function buildArtifact(root, artifact) {
  return {
    ...artifact,
    absEntry: join(root, artifact.entry),
    absOutfile: join(root, artifact.outfile),
  };
}

function createExtensionRecord(root, config, registration) {
  const { packagePath, absPath, packageJson, hasPackageJson } = registration;
  const name = posix.basename(packagePath);
  const pkg = hasPackageJson ? loadJson(packageJson) : null;
  const bundle = buildArtifact(absPath, {
    kind: "bundle",
    entry: ExtensionRuntime.SourceEntry,
    outfile: ExtensionRuntime.PackageRuntimeEntry,
  });
  return {
    name,
    packagePath,
    runtimeEntries: pkg === null ? undefined : (pkg?.pi?.extensions ?? []),
    artifacts: [
      bundle,
      ...(config.sidecars?.[name] ?? []).map((sidecar) =>
        buildArtifact(absPath, { ...sidecar, kind: "sidecar" }),
      ),
    ],
    defaultDisabled: DEFAULT_DISABLED_EXTENSIONS.includes(name),
    sourceIssue: existsSync(bundle.absEntry)
      ? undefined
      : `${name}: missing source entry ${relativeFromRepo(bundle.absEntry, root)}`,
  };
}

export function loadExtensionManifest() {
  const root = repoRoot;
  const packagePath = join(root, "package.json");
  const configPath = join(root, "pi-build.config.json");
  const pkg = loadJson(packagePath);
  const config = loadJson(configPath);
  const extensionsDir = normalizePackagePath(config.extensionsDir ?? "extensions");
  const registrations = (pkg.pi?.extensions ?? []).map((path) => packageRegistration(root, path));
  const workspacePaths = new Set((pkg.workspaces ?? []).map(normalizePackagePath));
  const libraries = Object.entries(config.libraries ?? {}).map(([name, artifact]) =>
    buildArtifact(root, { name, ...artifact }),
  );
  const extensions = registrations
    .filter(({ packagePath }) => packagePath.startsWith(`${extensionsDir}/`))
    .map((registration) => createExtensionRecord(root, config, registration));
  return {
    repoRoot: root,
    pkg,
    config,
    extensionsDir,
    registrations,
    workspacePaths,
    libraries,
    libraryOutputDirs: new Set(libraries.map(({ absOutfile }) => dirname(absOutfile))),
    extensions,
    activeNames: new Set(extensions.map((ext) => ext.name)),
    activePackagePaths: new Set(extensions.map((ext) => ext.packagePath)),
  };
}

export function listExtensionDirs(extensionsDir, root = repoRoot) {
  const absDir = join(root, normalizePackagePath(extensionsDir));
  if (!existsSync(absDir)) return [];
  return readdirSync(absDir)
    .map((name) => ({ name, absPath: join(absDir, name) }))
    .filter((entry) => statSync(entry.absPath).isDirectory());
}

export function relativeFromRepo(absPath, root = repoRoot) {
  return absPath.replace(`${root}${sep}`, "").replaceAll("\\", "/");
}
