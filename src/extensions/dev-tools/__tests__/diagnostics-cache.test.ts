import { it } from "@effect/vitest";
import { Deferred, Effect, Fiber, Scheduler } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect } from "vitest";
import { DiagnosticsCache } from "../diagnostics-cache";
import type { DiagnosticItem } from "../protocol";

const uri = "file:///effect.ts";
const otherUri = "file:///other.ts";

const effectDiagnostic: DiagnosticItem = {
  line: 2,
  character: 1,
  severity: "error",
  code: "TS3",
  message: "effect(floatingEffect)",
};

const forkWaiters = (
  cache: DiagnosticsCache,
  waiterUri: string,
  count: number,
  timeoutMs = 1_000,
) =>
  Effect.forEach(Array.from({ length: count }), () =>
    cache.waitForSettledEffect(waiterUri, 10, timeoutMs).pipe(Effect.forkChild),
  );

describe("DiagnosticsCache", () => {
  it.effect("waits past the initial publication until the latest revision settles", () =>
    Effect.gen(function* () {
      const cache = new DiagnosticsCache();
      const completed = yield* Deferred.make<void>();
      const waiting = yield* cache
        .waitForSettledEffect(uri, 10, 100)
        .pipe(Effect.andThen(Deferred.succeed(completed, undefined)), Effect.forkChild);
      yield* Effect.yieldNow;

      cache.publish(uri, []);
      yield* Effect.yieldNow;
      yield* TestClock.adjust(5);
      cache.publish(uri, [{ ...effectDiagnostic, message: "revision-2" }]);
      yield* TestClock.adjust(5);
      cache.publish(uri, [{ ...effectDiagnostic, message: "revision-3" }]);
      yield* TestClock.adjust(5);
      cache.publish(uri, [effectDiagnostic]);

      yield* TestClock.adjust(9);
      expect(yield* Deferred.isDone(completed)).toBe(false);
      yield* TestClock.adjust(1);
      yield* Fiber.join(waiting);

      expect(cache.get(uri)).toEqual([effectDiagnostic]);
      expect(cache.pendingWaiterCount).toBe(0);
    }),
  );

  it.effect("bounds the wait even if new revisions keep arriving", () =>
    Effect.gen(function* () {
      const cache = new DiagnosticsCache();
      const completed = yield* Deferred.make<void>();
      cache.publish(uri, []);
      const waiting = yield* cache
        .waitForSettledEffect(uri, 10, 50)
        .pipe(Effect.andThen(Deferred.succeed(completed, undefined)), Effect.forkChild);
      for (let i = 0; i < 5; i++) {
        yield* TestClock.adjust(9);
        cache.publish(uri, [effectDiagnostic]);
      }
      yield* TestClock.adjust(5);
      expect(yield* Deferred.isDone(completed)).toBe(true);
      yield* Fiber.join(waiting);
      expect(cache.pendingWaiterCount).toBe(0);
    }),
  );

  it.effect("completes every waiter for one URI without disturbing another URI", () =>
    Effect.gen(function* () {
      const cache = new DiagnosticsCache();
      const uriWaiters = yield* forkWaiters(cache, uri, 2);
      const otherWaiters = yield* forkWaiters(cache, otherUri, 1);
      yield* Effect.yieldNow;
      expect(cache.pendingWaiterCount).toBe(3);

      cache.publish(uri, [effectDiagnostic]);
      yield* TestClock.adjust(10);
      yield* Effect.forEach(uriWaiters, Fiber.join, { discard: true });
      expect(cache.pendingWaiterCount).toBe(1);

      cache.publish(otherUri, []);
      yield* TestClock.adjust(10);
      yield* Effect.forEach(otherWaiters, Fiber.join, { discard: true });
      expect(cache.pendingWaiterCount).toBe(0);
    }),
  );

  it.effect(
    "still accepts a first publication during the quiet period after the initial timeout",
    () =>
      Effect.gen(function* () {
        const cache = new DiagnosticsCache();
        const waiting = yield* cache.waitForSettledEffect(uri, 10, 100).pipe(
          Effect.map(() => cache.get(uri)),
          Effect.forkChild,
        );
        yield* TestClock.adjust(105);
        cache.publish(uri, [effectDiagnostic]);
        yield* TestClock.adjust(10);

        expect(yield* Fiber.join(waiting)).toEqual([effectDiagnostic]);
        expect(cache.pendingWaiterCount).toBe(0);
      }),
  );

  it.effect("stops waiting when the server stays silent and does not repeat the quiet period", () =>
    Effect.gen(function* () {
      const cache = new DiagnosticsCache();
      const first = yield* cache.waitForSettledEffect(uri, 10, 100).pipe(Effect.forkChild);
      yield* TestClock.adjust(110);
      yield* Fiber.join(first);

      const repeat = yield* cache.waitForSettledEffect(uri, 10, 100).pipe(Effect.forkChild);
      yield* TestClock.adjust(100);
      yield* Fiber.join(repeat);
      expect(cache.get(uri)).toEqual([]);
      expect(cache.pendingWaiterCount).toBe(0);
    }),
  );

  it.effect("releases deleted documents and cannot follow a reopened URI after clear", () =>
    Effect.gen(function* () {
      const cache = new DiagnosticsCache();
      const [deleted] = yield* forkWaiters(cache, otherUri, 1);
      const [cleared] = yield* forkWaiters(cache, uri, 1);
      yield* Effect.yieldNow;
      expect(cache.pendingWaiterCount).toBe(2);

      cache.delete(otherUri);
      yield* Fiber.join(deleted);
      expect(cache.pendingWaiterCount).toBe(1);

      cache.publish(uri, []);
      cache.clear();
      cache.publish(uri, [effectDiagnostic]);
      yield* Effect.yieldNow;
      expect(cache.pendingWaiterCount).toBe(0);
      yield* Fiber.join(cleared);
      expect(cache.get(uri)).toEqual([effectDiagnostic]);
    }).pipe(Effect.provideService(Scheduler.MaxOpsBeforeYield, 20)),
  );

  it.effect("removes interrupted Effect waiters", () =>
    Effect.gen(function* () {
      const cache = new DiagnosticsCache();
      cache.publish(otherUri, [effectDiagnostic]);
      const first = yield* cache.waitForSettledEffect(uri).pipe(Effect.forkChild);
      const settled = yield* cache.waitForSettledEffect(otherUri).pipe(Effect.forkChild);
      yield* Effect.yieldNow;
      expect(cache.pendingWaiterCount).toBe(2);

      yield* Fiber.interruptAll([first, settled]);

      expect(cache.pendingWaiterCount).toBe(0);
    }),
  );
});
