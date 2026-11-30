import { it, expect } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Queue, Scope } from "effect";
import { TestClock } from "effect/testing";
import { makeStatusPublisher } from "../session-status";

it.effect(
  "coalesces transitions without losing a repeated completion, then polls for theme changes",
  () =>
    Effect.gen(function* () {
      const writes = yield* Queue.unbounded<string>();
      const firstCompletion = yield* Deferred.make<void>();
      const release = Deferred.succeed(firstCompletion, undefined);
      const set = yield* makeStatusPublisher({
        publish: ({ state, revision }) =>
          Effect.gen(function* () {
            yield* Queue.offer(writes, `${state}:${revision}`);
            if (revision === 2) yield* Deferred.await(firstCompletion);
          }),
        close: Effect.void,
      });
      yield* Effect.gen(function* () {
        expect(yield* Queue.take(writes)).toBe("idle:0");
        set("running");
        set("done");
        expect(yield* Queue.take(writes)).toBe("done:2");
        set("running");
        set("done");
        yield* release;
        expect(yield* Queue.take(writes)).toBe("done:4");
        yield* TestClock.adjust(999);
        expect(yield* Queue.size(writes)).toBe(0);
        yield* TestClock.adjust(1);
        expect(yield* Queue.take(writes)).toBe("done:4");
      }).pipe(Effect.ensuring(release));
    }),
);

it.effect(
  "drains the current write before cleanup and never publishes a queued update after closing",
  () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));
      const started = yield* Deferred.make<void>();
      const closing = yield* Deferred.make<void>();
      const finish = yield* Deferred.make<void>();
      yield* Effect.addFinalizer(() => Deferred.succeed(finish, undefined));
      const order: string[] = [];
      const set = yield* Scope.provide(
        makeStatusPublisher({
          publish: ({ state }) =>
            Effect.gen(function* () {
              order.push(state);
              yield* Deferred.succeed(started, undefined);
              yield* Deferred.await(finish);
              order.push("write finished");
            }),
          close: Effect.sync(() => {
            order.push("metadata removed");
          }),
        }),
        scope,
      );
      yield* Scope.addFinalizer(scope, Deferred.succeed(closing, undefined));
      yield* Deferred.await(started);
      set("running");
      const close = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* Deferred.await(closing);
      expect(order).toEqual(["idle"]);
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(close);
      yield* TestClock.adjust(2_000);
      expect(order).toEqual(["idle", "write finished", "metadata removed"]);
    }),
);
