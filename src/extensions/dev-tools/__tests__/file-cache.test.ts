import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Ref } from "effect";
import { beforeEach, describe, expect, vi } from "vitest";
import { FileCache, MAX_FILE_SIZE_BYTES, type FileCacheFileSystem } from "../file-cache";

const fsMocks = {
  stat: vi.fn<(path: string) => Promise<{ size: number }>>(),
  readFile: vi.fn<(path: string, encoding: "utf8") => Promise<string>>(),
} satisfies FileCacheFileSystem;

function createCache(): FileCache {
  return new FileCache(fsMocks);
}

beforeEach(() => {
  fsMocks.stat.mockReset().mockResolvedValue({ size: 1 });
  fsMocks.readFile.mockReset();
});

describe("FileCache", () => {
  it.effect("keeps 64 least-recently-used entries", () =>
    Effect.gen(function* () {
      fsMocks.readFile.mockImplementation(async (path) => `content:${path}`);
      const cache = createCache();
      const paths = Array.from({ length: 65 }, (_, index) => `/file-${index}.ts`);

      for (const path of paths.slice(0, 64)) yield* cache.extractLinesEffect(path, 0, 0);
      yield* cache.extractLinesEffect(paths[0], 0, 0);
      yield* cache.extractLinesEffect(paths[64], 0, 0);
      yield* cache.extractLinesEffect(paths[0], 0, 0);
      yield* cache.extractLinesEffect(paths[1], 0, 0);

      expect(fsMocks.readFile.mock.calls.filter(([path]) => path === paths[0])).toHaveLength(1);
      expect(fsMocks.readFile.mock.calls.filter(([path]) => path === paths[1])).toHaveLength(2);
      expect(fsMocks.readFile).toHaveBeenCalledTimes(66);
    }),
  );

  it.effect("reloads only the invalidated path", () =>
    Effect.gen(function* () {
      const contents = new Map([
        ["/a.ts", "a:one"],
        ["/b.ts", "b:one"],
      ]);
      fsMocks.readFile.mockImplementation(async (path) => contents.get(path) ?? "");
      const cache = createCache();

      expect(yield* cache.extractLinesEffect("/a.ts", 0, 0)).toBe("a:one");
      expect(yield* cache.extractLinesEffect("/b.ts", 0, 0)).toBe("b:one");
      contents.set("/a.ts", "a:two");
      contents.set("/b.ts", "b:two");
      expect(yield* cache.extractLinesEffect("/a.ts", 0, 0)).toBe("a:one");
      expect(yield* cache.extractLinesEffect("/b.ts", 0, 0)).toBe("b:one");

      cache.invalidate("/a.ts");
      expect(yield* cache.extractLinesEffect("/a.ts", 0, 0)).toBe("a:two");
      expect(yield* cache.extractLinesEffect("/b.ts", 0, 0)).toBe("b:one");
    }),
  );

  it.effect("keeps a shared lookup alive when its native waiter is interrupted", () =>
    Effect.gen(function* () {
      const context = yield* Effect.context();
      const runPromise = Effect.runPromiseWith(context);
      const lookupStarted = yield* Deferred.make<void>();
      const releaseLookup = yield* Deferred.make<void>();
      const lookupCount = yield* Ref.make(0);
      fsMocks.readFile.mockImplementation(async () =>
        runPromise(
          Effect.gen(function* () {
            const count = yield* Ref.updateAndGet(lookupCount, (current) => current + 1);
            if (count === 1) yield* Deferred.succeed(lookupStarted, undefined);
            yield* Deferred.await(releaseLookup);
            return "shared";
          }),
        ),
      );
      const cache = createCache();

      const first = yield* cache.extractLinesEffect("/shared.ts", 0, 0).pipe(Effect.forkChild);
      yield* Deferred.await(lookupStarted);
      const second = runPromise(cache.extractLinesEffect("/shared.ts", 0, 0));
      yield* Effect.yieldNow;
      yield* Fiber.interrupt(first);
      yield* Deferred.succeed(releaseLookup, undefined);

      expect(yield* Effect.promise(() => second)).toBe("shared");
      expect(yield* Ref.get(lookupCount)).toBe(1);
      expect(fsMocks.stat).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("retries a file after an oversized result", () =>
    Effect.gen(function* () {
      fsMocks.stat
        .mockResolvedValueOnce({ size: MAX_FILE_SIZE_BYTES + 1 })
        .mockResolvedValueOnce({ size: 1 });
      fsMocks.readFile.mockResolvedValue("now-small");
      const cache = createCache();

      expect(yield* cache.extractLinesEffect("/changing.ts", 0, 0)).toBeNull();
      expect(fsMocks.readFile).not.toHaveBeenCalled();
      expect(yield* cache.extractLinesEffect("/changing.ts", 0, 0)).toBe("now-small");
      expect(fsMocks.stat).toHaveBeenCalledTimes(2);
      expect(fsMocks.readFile).toHaveBeenCalledTimes(1);
    }),
  );

  it.effect("skips reading when stat fails and retries on the next lookup", () =>
    Effect.gen(function* () {
      fsMocks.stat.mockRejectedValueOnce(new Error("stat failed"));
      fsMocks.readFile.mockResolvedValue("ready");
      const cache = createCache();

      expect(yield* cache.extractLinesEffect("/retry-stat.ts", 0, 0)).toBeNull();
      expect(fsMocks.readFile).not.toHaveBeenCalled();
      expect(yield* cache.extractLinesEffect("/retry-stat.ts", 0, 0)).toBe("ready");
      expect(fsMocks.stat).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("retries a file after a read failure", () =>
    Effect.gen(function* () {
      fsMocks.readFile
        .mockRejectedValueOnce(new Error("unreadable"))
        .mockResolvedValueOnce("ready");
      const cache = createCache();

      expect(yield* cache.extractLinesEffect("/retry.ts", 0, 0)).toBeNull();
      expect(yield* cache.extractLinesEffect("/retry.ts", 0, 0)).toBe("ready");
      expect(fsMocks.stat).toHaveBeenCalledTimes(2);
      expect(fsMocks.readFile).toHaveBeenCalledTimes(2);
    }),
  );

  it.effect("preserves line extraction and block expansion behavior", () =>
    Effect.gen(function* () {
      const contents = new Map([
        ["/lines.ts", " first \nsecond\nthird"],
        ["/block.ts", "function value() {\n  if (ready) {\n    return 1;\n  }\n}"],
        ["/plain.ts", "const value = 1;\nnext();\nlast();"],
        ["/empty.ts", ""],
      ]);
      fsMocks.readFile.mockImplementation(async (path) => contents.get(path) ?? "");
      const cache = createCache();

      expect(yield* cache.getLineEffect("/lines.ts", 1)).toBe("first");
      expect(yield* cache.getLineEffect("/lines.ts", 99)).toBe("");
      expect(yield* cache.extractLinesEffect("/lines.ts", 1, 2)).toBe("second\nthird");
      expect(yield* cache.expandToBlockEffect("/block.ts", 0, 0)).toBe(4);
      expect(yield* cache.expandToBlockEffect("/plain.ts", 0, 0, 2)).toBe(1);
      expect(yield* cache.expandToBlockEffect("/plain.ts", 0, 10, 3)).toBe(2);
      expect(yield* cache.getLineEffect("/empty.ts", 1)).toBe("");
      expect(yield* cache.extractLinesEffect("/empty.ts", 0, 0)).toBeNull();
      expect(yield* cache.expandToBlockEffect("/empty.ts", 0, 7)).toBe(7);
    }),
  );
});
