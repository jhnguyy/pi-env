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

export function normalizePackagePath(path) {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\/$/, "");
}

function extensionAbsPath(root, packagePath) {
  return join(root, ...normalizePackagePath(packagePath).split("/"));
}

export function extensionPaths(root, packagePath) {
  const normalized = normalizePackagePath(packagePath);
  const absPath = extensionAbsPath(root, normalized);
  return {
    packagePath: normalized,
    absPath,
    packageJson: join(absPath, "package.json"),
  };
}

function normalizedPathSet(paths = []) {
  return new Set(paths.map((path) => normalizePackagePath(path)));
}

function loadExtensionPackage(paths) {
  if (!existsSync(paths.packageJson)) return null;
  return loadJson(paths.packageJson);
}

function buildArtifact(root, artifact) {
  return {
    ...artifact,
    absEntry: join(root, artifact.entry),
    absOutfile: join(root, artifact.outfile),
  };
}

function createExtensionRecord(root, config, packagePath) {
  const paths = extensionPaths(root, packagePath);
  const name = posix.basename(paths.packagePath);
  const packageJson = loadExtensionPackage(paths);
  const bundle = buildArtifact(paths.absPath, {
    kind: "bundle",
    entry: ExtensionRuntime.SourceEntry,
    outfile: ExtensionRuntime.PackageRuntimeEntry,
  });
  return {
    name,
    ...paths,
    runtimeEntries: packageJson?.pi?.extensions ?? [],
    artifacts: [
      bundle,
      ...(config.sidecars?.[name] ?? []).map((sidecar) =>
        buildArtifact(paths.absPath, { ...sidecar, kind: "sidecar" }),
      ),
    ],
    defaultDisabled: DEFAULT_DISABLED_EXTENSIONS.includes(name),
    hasPackageJson: packageJson !== null,
    sourceEntry: bundle.absEntry,
    hasSourceEntry: existsSync(bundle.absEntry),
  };
}

export function loadExtensionManifest() {
  const root = repoRoot;
  const packagePath = join(root, "package.json");
  const configPath = join(root, "pi-build.config.json");
  const pkg = loadJson(packagePath);
  const config = loadJson(configPath);
  const extensionsDir = normalizePackagePath(config.extensionsDir ?? "extensions");
  const packageExtensions = pkg.pi?.extensions ?? [];
  const workspacePaths = normalizedPathSet(pkg.workspaces ?? []);
  const libraries = Object.entries(config.libraries ?? {}).map(([name, artifact]) =>
    buildArtifact(root, { name, ...artifact }),
  );
  const extensions = packageExtensions
    .map((path) => normalizePackagePath(path))
    .filter((path) => path.startsWith(`${extensionsDir}/`))
    .map((path) => createExtensionRecord(root, config, path));
  return {
    repoRoot: root,
    pkg,
    config,
    extensionsDir,
    packageExtensions,
    workspacePaths,
    libraries,
    extensions,
    activeNames: new Set(extensions.map((ext) => ext.name)),
    activePackagePaths: new Set(extensions.map((ext) => ext.packagePath)),
  };
}

export function listExtensionDirs(extensionsDir, root = repoRoot) {
  const absDir = extensionAbsPath(root, extensionsDir);
  if (!existsSync(absDir)) return [];
  return readdirSync(absDir)
    .map((name) => ({ name, absPath: join(absDir, name) }))
    .filter((entry) => statSync(entry.absPath).isDirectory());
}

export function relativeFromRepo(absPath, root = repoRoot) {
  return absPath.replace(`${root}${sep}`, "").replaceAll("\\", "/");
}
