import { readFile, stat } from "node:fs/promises";
import { Cache, Data, Duration, Effect, Exit } from "effect";

export interface FileCacheFileSystem {
  readonly stat: (path: string) => Promise<{ readonly size: number }>;
  readonly readFile: (path: string, encoding: "utf8") => Promise<string>;
}

const nodeFileSystem: FileCacheFileSystem = { readFile, stat };

/** Maximum file size to read. Larger files return null. */
export const MAX_FILE_SIZE_BYTES = 512 * 1024;

/** Maximum number of cached files. Least-recently-used entries are evicted above this limit. */
const MAX_CACHE_ENTRIES = 64;

class FileCacheReadError extends Data.TaggedError("FileCacheReadError")<{
  readonly cause: unknown;
}> {}

class FileCacheSizeError extends Data.TaggedError("FileCacheSizeError")<{
  readonly size: number;
}> {}

type FileCacheLookupError = FileCacheReadError | FileCacheSizeError;

const readError = (cause: unknown) => new FileCacheReadError({ cause });

const loadLines = Effect.fnUntraced(function* (
  fileSystem: FileCacheFileSystem,
  path: string,
): Effect.fn.Return<readonly string[], FileCacheLookupError> {
  const { size } = yield* Effect.tryPromise({
    try: () => fileSystem.stat(path),
    catch: readError,
  });
  if (size > MAX_FILE_SIZE_BYTES) return yield* new FileCacheSizeError({ size });

  const content = yield* Effect.tryPromise({
    try: () => fileSystem.readFile(path, "utf8"),
    catch: readError,
  });
  return content ? content.split("\n") : [];
});

/**
 * Async, size-bounded file reads shared across dev-tools handlers.
 *
 * Failed lookups expire immediately so a missing, unreadable, or oversized
 * file can be retried after it changes.
 */
export class FileCache {
  private readonly cache: Cache.Cache<string, readonly string[], FileCacheLookupError>;

  constructor(fileSystem: FileCacheFileSystem = nodeFileSystem) {
    this.cache = Effect.runSync(
      Cache.makeWith((path) => loadLines(fileSystem, path), {
        capacity: MAX_CACHE_ENTRIES,
        timeToLive: (exit) => (Exit.isFailure(exit) ? Duration.zero : Duration.infinity),
      }),
    );
  }

  /** Get a single line from a file (1-indexed). Returns empty string on any failure. */
  getLineEffect = Effect.fnUntraced(function* (this: FileCache, path: string, lineNumber: number) {
    const lines = yield* this.readLines(path);
    return (lines?.[lineNumber - 1] ?? "").trim();
  });

  /** Extract a 0-indexed, inclusive range. Returns null for an empty or unreadable file. */
  extractLinesEffect = Effect.fnUntraced(function* (
    this: FileCache,
    path: string,
    startLine: number,
    endLine: number,
  ) {
    const lines = yield* this.readLines(path);
    return lines?.length ? lines.slice(startLine, endLine + 1).join("\n") : null;
  });

  /**
   * Expand a range to include the full declaration block.
   * Starting from startLine (0-indexed), finds a reasonable end by looking for
   * matching braces. Returns the final 0-indexed end line.
   */
  expandToBlockEffect = Effect.fnUntraced(function* (
    this: FileCache,
    path: string,
    startLine: number,
    givenEndLine: number,
    maxLines = 30,
  ) {
    const lines = yield* this.readLines(path);
    if (!lines?.length) return givenEndLine;

    if (givenEndLine > startLine) {
      return Math.min(givenEndLine, startLine + maxLines - 1);
    }

    let depth = 0;
    let foundOpen = false;
    for (let i = startLine; i < lines.length && i < startLine + maxLines; i++) {
      for (const character of lines[i]) {
        if (character === "{") {
          depth++;
          foundOpen = true;
        }
        if (character === "}") depth--;
      }
      if (foundOpen && depth === 0) return i;
    }

    return Math.min(startLine + maxLines - 1, lines.length - 1);
  });

  /** Invalidate a specific path after the file changes. */
  invalidate(path: string): void {
    Effect.runSync(Cache.invalidate(this.cache, path));
  }

  private readLines(path: string): Effect.Effect<readonly string[] | null> {
    return Cache.get(this.cache, path).pipe(Effect.orElseSucceed(() => null));
  }
}
