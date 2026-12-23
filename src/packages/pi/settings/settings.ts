/**
 * @module _shared/settings
 * @purpose Effect Schema decoding for Pi effective and global settings, and locked global settings updates.
 */
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname, join } from "node:path";
import lockfile from "proper-lockfile";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { Data, Effect, Schema, type Scope } from "effect";
import { isObject } from "../../values/object";

type SettingsBlock = Record<string, unknown>;

export const SettingsSource = {
  Effective: "effective",
  Global: "global",
} as const;
export type SettingsSource = (typeof SettingsSource)[keyof typeof SettingsSource];

export interface GlobalSettingsEnv {
  globalSettingsPath(): string;
  readFile(path: string, encoding: BufferEncoding): string;
}

export class SettingsReadError extends Data.TaggedError("SettingsReadError")<{
  readonly source: SettingsSource;
  readonly path: string;
  readonly cause: unknown;
}> {}

export class SettingsDecodeError extends Data.TaggedError("SettingsDecodeError")<{
  readonly source: SettingsSource;
  readonly cause: unknown;
  readonly key?: string;
  readonly path?: string;
}> {}

type SettingsError = SettingsReadError | SettingsDecodeError;

export interface UpdateGlobalSettingsOptions {
  readonly validate?: (currentBlock: SettingsBlock) => string | undefined;
}

export class SettingsWriteError extends Data.TaggedError("SettingsWriteError")<{
  readonly path: string;
  readonly message: string;
  readonly cause: unknown;
}> {}

const SettingsObjectSchema = Schema.Record(Schema.String, Schema.Unknown);

export const defaultGlobalSettingsEnv: GlobalSettingsEnv = {
  globalSettingsPath: () => join(getAgentDir(), "settings.json"),
  readFile: readFileSync,
};

export function hasSettingsBlock(settings: unknown, key: string): boolean {
  return isObject(settings) && key in settings && settings[key] !== undefined;
}

export function decodeSettingsBlockEffect<
  S extends Schema.Constraint & { readonly DecodingServices: never },
>(settings: unknown, key: string, schema: S): Effect.Effect<S["Type"], SettingsDecodeError> {
  if (!isObject(settings)) {
    return Effect.fail(
      new SettingsDecodeError({
        source: SettingsSource.Effective,
        key,
        cause: settings,
      }),
    );
  }
  const raw = settings[key];
  if (raw !== undefined && !isObject(raw)) {
    return Effect.fail(
      new SettingsDecodeError({
        source: SettingsSource.Effective,
        key,
        cause: raw,
      }),
    );
  }
  return Schema.decodeUnknownEffect(schema)(raw ?? {}).pipe(
    Effect.mapError(
      (cause) =>
        new SettingsDecodeError({
          source: SettingsSource.Effective,
          key,
          cause,
        }),
    ),
  );
}

export function decodeSettingsBlockSync<
  S extends Schema.Constraint & { readonly DecodingServices: never },
>(settings: unknown, key: string, schema: S): S["Type"] {
  return Effect.runSync(decodeSettingsBlockEffect(settings, key, schema));
}

/** Decodes a block from the user's global settings alone, for a choice a project must not override. */
export function decodeGlobalSettingsBlockEffect<
  S extends Schema.Constraint & { readonly DecodingServices: never },
>(
  key: string,
  schema: S,
  env: GlobalSettingsEnv = defaultGlobalSettingsEnv,
): Effect.Effect<S["Type"], SettingsError> {
  const path = env.globalSettingsPath();
  return readGlobalSettingsDocumentEffect(path, env).pipe(
    Effect.flatMap((document) => decodeSettingsBlockEffect(document, key, schema)),
    Effect.catchTag("SettingsDecodeError", (error) =>
      Effect.fail(
        new SettingsDecodeError({ source: SettingsSource.Global, path, key, cause: error.cause }),
      ),
    ),
  );
}

export const updateGlobalSettingsBlockEffect = Effect.fnUntraced(function* (
  key: string,
  patch: SettingsBlock,
  env: GlobalSettingsEnv = defaultGlobalSettingsEnv,
  options?: UpdateGlobalSettingsOptions,
): Effect.fn.Return<void, SettingsError | SettingsWriteError, Scope.Scope> {
  const path = env.globalSettingsPath();
  const failure = (cause: unknown) =>
    new SettingsWriteError({
      path,
      message: `Could not update ${path}: ${cause instanceof Error ? cause.message : "settings write failed"}`,
      cause,
    });
  yield* Effect.acquireRelease(
    Effect.try({
      try: () => {
        mkdirSync(dirname(path), { recursive: true });
        return lockfile.lockSync(path, { realpath: false });
      },
      catch: failure,
    }),
    (release) => Effect.try({ try: release, catch: failure }).pipe(Effect.orDie),
  );
  yield* Effect.try({
    try: () => {
      if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) {
        throw new Error("The settings file is a symlink. Edit its managed source instead.");
      }
    },
    catch: failure,
  });
  const document = yield* readGlobalSettingsDocumentEffect(path, env);
  if (key in document && !isObject(document[key])) {
    return yield* new SettingsDecodeError({
      source: SettingsSource.Global,
      path,
      key,
      cause: document[key],
    });
  }
  const currentBlock = objectAt(document, key);
  const conflict = options?.validate?.(currentBlock);
  if (conflict !== undefined) {
    return yield* new SettingsWriteError({
      path,
      message: conflict,
      cause: currentBlock,
    });
  }
  yield* Effect.try({
    try: () => {
      const temporary = `${path}.${randomUUID()}.tmp`;
      const updated = { ...document, [key]: { ...currentBlock, ...patch } };
      try {
        writeFileSync(temporary, `${JSON.stringify(updated, null, 2)}\n`, {
          mode: 0o600,
          flag: "wx",
        });
        renameSync(temporary, path);
      } finally {
        rmSync(temporary, { force: true });
      }
    },
    catch: failure,
  });
}, Effect.scoped);

function objectAt(root: SettingsBlock, key: string): SettingsBlock {
  const value = root[key];
  return isObject(value) ? value : {};
}

function parseBooleanSetting(value: unknown): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (typeof value !== "string") return undefined;
  if (/^(1|true|yes|on)$/i.test(value.trim())) return true;
  if (/^(0|false|no|off)$/i.test(value.trim())) return false;
  return undefined;
}

export function booleanSetting(value: unknown, envValue: unknown, defaultValue: boolean): boolean {
  return parseBooleanSetting(envValue) ?? parseBooleanSetting(value) ?? defaultValue;
}

const readGlobalSettingsDocumentEffect = Effect.fnUntraced(function* (
  path: string,
  env: GlobalSettingsEnv,
): Effect.fn.Return<SettingsBlock, SettingsError> {
  const content = yield* Effect.try({
    try: () => env.readFile(path, "utf8"),
    catch: (cause) => new SettingsReadError({ source: SettingsSource.Global, path, cause }),
  }).pipe(
    Effect.catchIf(
      (error) => isMissingFileError(error.cause),
      () => Effect.succeed(null),
    ),
  );
  if (content === null) return {};

  const parsed = yield* Effect.try({
    try: () => JSON.parse(content) as unknown,
    catch: (cause) => new SettingsDecodeError({ source: SettingsSource.Global, path, cause }),
  });
  return yield* Schema.decodeUnknownEffect(SettingsObjectSchema)(parsed).pipe(
    Effect.mapError(
      (cause) => new SettingsDecodeError({ source: SettingsSource.Global, path, cause }),
    ),
  );
});

function isMissingFileError(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT";
}
