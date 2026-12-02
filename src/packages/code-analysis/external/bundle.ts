import { access, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { Metafile } from "esbuild";
import { Effect, Result, Schema } from "effect";
import { AnalyzerName, AnalyzerRunError, FindingKind, Severity, type Finding } from "../model.js";
import {
  DEFAULT_EXTERNAL_TIMEOUT_MS,
  nodeAnalyzerEnvironment,
  ProcessService,
  type StreamProcessOptions,
} from "../process.js";
import type { Scope } from "../scope.js";
import { normalizeBundleMetafile } from "./parsers.js";
import type { BundleWorkerRequest, BundleWorkerResponse } from "./bundle-protocol.js";

const slash = (value: string): string => value.replaceAll("\\", "/");
const WORKER = fileURLToPath(
  new URL("../../../../scripts/analyze-bundle-worker.ts", import.meta.url),
);
const NODE_RUNNER = fileURLToPath(new URL("../../../../scripts/node-run.sh", import.meta.url));
const BUNDLE_OUTPUT_LIMIT_BYTES = 32 * 1024 * 1024;

interface PackageSideEffectsResult {
  sideEffects?: boolean | readonly string[];
  source: "package" | "root" | "missing";
}
interface PackageManifest {
  workspaces?: readonly string[];
  pi?: { extensions?: readonly string[] };
  sideEffects?: PackageSideEffectsResult["sideEffects"];
}

const Strings = Schema.Array(Schema.String);
const decodeJson = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Unknown));
const decodeWorkspaces = Schema.decodeUnknownResult(
  Schema.Struct({ workspaces: Schema.optionalKey(Strings) }),
);
const decodePi = Schema.decodeUnknownResult(
  Schema.Struct({
    pi: Schema.optionalKey(Schema.Struct({ extensions: Schema.optionalKey(Strings) })),
  }),
);
const decodeExternals = Schema.decodeUnknownResult(
  Schema.Struct({ externals: Schema.optionalKey(Strings) }),
);
const decodeSideEffects = Schema.decodeUnknownResult(
  Schema.Struct({ sideEffects: Schema.optionalKey(Schema.Union([Schema.Boolean, Strings])) }),
);

/** Missing or malformed optional JSON behaves like an absent configuration. */
function readJsonOrEffect(path: string): Effect.Effect<unknown> {
  return Effect.tryPromise(() => readFile(path, "utf8")).pipe(
    Effect.map((text) => Result.getOrElse(decodeJson(text), () => undefined)),
    Effect.orElseSucceed(() => undefined),
  );
}

function fileExistsEffect(path: string): Effect.Effect<boolean> {
  return Effect.tryPromise(() => access(path)).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
}

const extensionRoots = ["extensions", "src/extensions"];
const extensionDirectory = /^(?:src\/)?extensions\/[^/]+$/;

function extensionDirectoriesEffect(cwd: string): Effect.Effect<readonly string[]> {
  return Effect.forEach(extensionRoots, (root) =>
    Effect.tryPromise(() => readdir(resolve(cwd, root), { withFileTypes: true })).pipe(
      Effect.map((entries) =>
        entries.filter((entry) => entry.isDirectory()).map((entry) => `${root}/${entry.name}`),
      ),
      Effect.orElseSucceed(() => []),
    ),
  ).pipe(Effect.map((entries) => entries.flat()));
}

function manifestSideEffects(input: unknown): PackageSideEffectsResult["sideEffects"] {
  const decoded = decodeSideEffects(input);
  return Result.isSuccess(decoded) ? decoded.success.sideEffects : undefined;
}

function packageSideEffectsEffect(
  cwd: string,
  entryPoint: string,
  rootSideEffects: PackageManifest["sideEffects"],
): Effect.Effect<PackageSideEffectsResult> {
  return Effect.map(
    readJsonOrEffect(resolve(cwd, dirname(entryPoint), "package.json")),
    (input) => {
      const sideEffects = manifestSideEffects(input);
      if (sideEffects !== undefined) return { sideEffects, source: "package" };
      if (rootSideEffects !== undefined) return { sideEffects: rootSideEffects, source: "root" };
      return { source: "missing" };
    },
  );
}

function readConfiguredExternalsEffect(
  cwd: string,
): Effect.Effect<{ externals: readonly string[]; configured: boolean }> {
  return Effect.map(readJsonOrEffect(resolve(cwd, "pi-build.config.json")), (input) => {
    const value = decodeExternals(input);
    const externals = Result.isSuccess(value) ? value.success.externals : undefined;
    return { externals: externals ?? [], configured: externals !== undefined };
  });
}

function readPackageManifestEffect(cwd: string): Effect.Effect<PackageManifest> {
  return Effect.map(readJsonOrEffect(resolve(cwd, "package.json")), (input) => ({
    ...Result.getOrElse(decodeWorkspaces(input), () => ({})),
    ...Result.getOrElse(decodePi(input), () => ({})),
    sideEffects: manifestSideEffects(input),
  }));
}

export function discoverExtensionEntrypointsEffect(cwd: string): Effect.Effect<readonly string[]> {
  return Effect.flatMap(readPackageManifestEffect(cwd), (manifest) =>
    discoverFromManifestEffect(cwd, manifest),
  );
}

function discoverFromManifestEffect(
  cwd: string,
  manifest: PackageManifest,
): Effect.Effect<readonly string[]> {
  return Effect.gen(function* () {
    const registered = [...(manifest.pi?.extensions ?? []), ...(manifest.workspaces ?? [])].filter(
      (extension) => extensionDirectory.test(extension),
    );
    const discovered = yield* extensionDirectoriesEffect(cwd);
    const candidates = [
      ...new Set(
        [...registered, ...discovered].map((extension) =>
          slash(resolve(cwd, extension, "index.ts")),
        ),
      ),
    ];
    const entries = yield* Effect.forEach(candidates, (entry) =>
      Effect.map(fileExistsEffect(entry), (exists) => (exists ? entry : undefined)),
    );
    return entries
      .filter((entry): entry is string => entry !== undefined)
      .map((entry) => slash(relative(cwd, entry)))
      .sort();
  });
}

function scopedExtensionEntrypoints(
  scope: Scope,
  allEntrypoints: readonly string[],
): readonly string[] {
  if (scope.mode === "all") return allEntrypoints;
  const entrypointSet = new Set(allEntrypoints);
  const scoped = new Set<string>();
  for (const file of scope.files) {
    if (entrypointSet.has(file)) scoped.add(file);
    const match = /^((?:src\/)?extensions\/[^/]+)\//.exec(file);
    if (match !== null) {
      const entrypoint = `${match[1]}/index.ts`;
      if (entrypointSet.has(entrypoint)) scoped.add(entrypoint);
    }
  }
  return [...scoped].sort();
}

export interface BundleControls {
  beforeEntry?: (entrypoint: string) => boolean;
}

const bundleError = (cause: unknown): AnalyzerRunError =>
  new AnalyzerRunError({
    analyzer: AnalyzerName.Bundle,
    message: cause instanceof Error ? cause.message : String(cause),
  });

function workerMetafileEffect(
  cwd: string,
  entryPoint: string,
  externals: readonly string[],
  maxMemoryMb: number,
  timeoutMs: number,
): Effect.Effect<Metafile, AnalyzerRunError, ProcessService> {
  return Effect.acquireUseRelease(
    Effect.tryPromise({
      try: () => mkdtemp(join(tmpdir(), "pi-analyze-bundle-")),
      catch: bundleError,
    }),
    (outputDirectory) => {
      const request: BundleWorkerRequest = {
        version: 1,
        cwd,
        entryPoint,
        externals,
        outputDirectory,
      };
      const options: StreamProcessOptions = {
        cwd,
        env: nodeAnalyzerEnvironment(maxMemoryMb),
        timeoutMs,
        stdin: `${JSON.stringify(request)}\n`,
        stdoutLimitBytes: BUNDLE_OUTPUT_LIMIT_BYTES,
        stderrLimitBytes: BUNDLE_OUTPUT_LIMIT_BYTES,
      };
      return Effect.flatMap(ProcessService, ({ run }) => run(NODE_RUNNER, [WORKER], options)).pipe(
        Effect.flatMap(({ stdout }) =>
          Effect.try({
            try: () => {
              const response = JSON.parse(stdout) as Partial<BundleWorkerResponse> & {
                message?: string;
              };
              if (response.version !== 1 || response.ok !== true || response.metafile === undefined)
                throw new Error(response.message ?? "invalid worker response");
              return response.metafile;
            },
            catch: (cause) =>
              new AnalyzerRunError({
                analyzer: AnalyzerName.Bundle,
                message: `Invalid bundle worker output: ${cause instanceof Error ? cause.message : String(cause)}`,
              }),
          }),
        ),
        Effect.mapError((cause) =>
          cause instanceof AnalyzerRunError
            ? cause
            : new AnalyzerRunError({
                analyzer: AnalyzerName.Bundle,
                message: [cause.message, cause.stderr?.trim()].filter(Boolean).join("\n"),
              }),
        ),
      );
    },
    // The cleanup operation is best-effort. It matches the previous force-remove behavior.
    (outputDirectory) =>
      Effect.tryPromise(() => rm(outputDirectory, { recursive: true, force: true })).pipe(
        Effect.ignore,
      ),
  );
}

export const bundleAnalyzerEffect = Effect.fnUntraced(function* (
  cwd: string,
  scope: Scope,
  maxMemoryMb: number,
  timeoutMs: number = DEFAULT_EXTERNAL_TIMEOUT_MS,
  controls: BundleControls = {},
): Effect.fn.Return<Finding[], AnalyzerRunError, ProcessService> {
  const manifest = yield* readPackageManifestEffect(cwd);
  const entryPoints = scopedExtensionEntrypoints(
    scope,
    yield* discoverFromManifestEffect(cwd, manifest),
  );
  if (entryPoints.length === 0) return [];
  const { externals, configured } = yield* readConfiguredExternalsEffect(cwd);
  const findings: Finding[] = [];
  for (const entryPoint of entryPoints) {
    if (controls.beforeEntry?.(entryPoint) === false) break;
    const metafile = yield* workerMetafileEffect(
      cwd,
      entryPoint,
      externals,
      maxMemoryMb,
      timeoutMs,
    );
    const summary = normalizeBundleMetafile(metafile);
    const sideEffects = yield* packageSideEffectsEffect(cwd, entryPoint, manifest.sideEffects);
    findings.push({
      id: "",
      analyzer: AnalyzerName.Bundle,
      kind: FindingKind.Bundle,
      severity: Severity.Info,
      message: `Bundle: ${summary.outputBytes} bytes, ${summary.inputCount} inputs (${summary.packageInputCount} package inputs)`,
      location: { path: entryPoint, line: 1, column: 1 },
      data: {
        ...summary,
        ...(sideEffects.sideEffects !== undefined
          ? {
              packageSideEffects: sideEffects.sideEffects,
              treeShakeable: sideEffects.sideEffects === false,
              sideEffectsSource: sideEffects.source,
            }
          : { sideEffectsSource: sideEffects.source }),
        externals,
        externalsConfigured: configured,
      },
    });
    yield* Effect.yieldNow;
  }
  return findings;
});
