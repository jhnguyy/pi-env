import { it, expect } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Queue, Scope } from "effect";
import { TestClock } from "effect/testing";
import { makeStatusPublisher } from "../session";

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
            return false;
          }),
        close: Effect.void,
      });
      yield* Effect.gen(function* () {
        expect(yield* Queue.take(writes)).toBe("idle:0");
        set("working");
        set("done");
        expect(yield* Queue.take(writes)).toBe("done:2");
        set("working");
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
              return false;
            }),
          close: Effect.sync(() => {
            order.push("metadata removed");
          }),
        }),
        scope,
      );
      yield* Scope.addFinalizer(scope, Deferred.succeed(closing, undefined));
      yield* Deferred.await(started);
      set("working");
      const close = yield* Effect.forkChild(Scope.close(scope, Exit.void));
      yield* Deferred.await(closing);
      expect(order).toEqual(["idle"]);
      yield* Deferred.succeed(finish, undefined);
      yield* Fiber.join(close);
      yield* TestClock.adjust(2_000);
      expect(order).toEqual(["idle", "write finished", "metadata removed"]);
    }),
);

it.effect("polls only until the published state is acknowledged, then resumes after a change", () =>
  Effect.gen(function* () {
    const writes = yield* Queue.unbounded<string>();
    let acknowledged = false;
    const set = yield* makeStatusPublisher({
      publish: ({ state, revision }) =>
        Effect.gen(function* () {
          yield* Queue.offer(writes, `${state}:${revision}`);
          return acknowledged;
        }),
      close: Effect.void,
    });
    expect(yield* Queue.take(writes)).toBe("idle:0");
    yield* TestClock.adjust(1_000);
    expect(yield* Queue.take(writes), "unacknowledged state keeps polling").toBe("idle:0");
    acknowledged = true;
    yield* TestClock.adjust(1_000);
    expect(yield* Queue.take(writes), "last poll observes the acknowledgement").toBe("idle:0");
    yield* TestClock.adjust(10_000);
    expect(yield* Queue.size(writes), "acknowledged state stops polling").toBe(0);
    acknowledged = false;
    set("working");
    expect(yield* Queue.take(writes), "a state change wakes the publisher").toBe("working:1");
    yield* TestClock.adjust(1_000);
    expect(yield* Queue.take(writes), "polling resumes for the new state").toBe("working:1");
  }),
);
