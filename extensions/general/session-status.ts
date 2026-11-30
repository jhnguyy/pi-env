import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { colorToHex } from "@earendil-works/pi-tui";
import { Effect, Exit, Queue, Scope, Semaphore } from "effect";
import { statusDefinitions, type StatusState } from "./status";
import { TmuxStatus } from "./tmux-status";

const POLL_MS = 1_000;

type Snapshot = { state: StatusState; revision: number };
type StatusPort<E> = {
  publish(snapshot: Snapshot): Effect.Effect<void, E>;
  close: Effect.Effect<void, E>;
};

/** One publisher per Pi session. Only the newest snapshot needs to be painted. */
export const makeStatusPublisher = Effect.fnUntraced(function* <E>(
  port: StatusPort<E>,
  poll = Effect.sleep(POLL_MS),
) {
  let latest: Snapshot = { state: "idle", revision: 0 };
  const wakeup = yield* Queue.sliding<void>(1);
  yield* Effect.addFinalizer(() => Effect.ignore(port.close));

  const publish = Effect.suspend(() => port.publish(latest)).pipe(
    Effect.ignore,
    // Let the bounded tmux write finish before cleanup removes its pane metadata.
    Effect.uninterruptible,
  );
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        yield* publish;
        yield* Effect.race(Queue.take(wakeup), poll);
      }),
    ),
  );

  return (state: StatusState) => {
    if (state !== latest.state) latest = { state, revision: latest.revision + 1 };
    // Pi dispatches this event synchronously; the fiber owns all publication.
    Queue.offerUnsafe(wakeup, undefined);
  };
});

// Keep the Node timer unref'd as before. The worker scope still cancels it on shutdown.
const poll = Effect.callback<void>((resume) => {
  const timer = setTimeout(() => resume(Effect.void), POLL_MS);
  timer.unref();
  return Effect.sync(() => clearTimeout(timer));
});

const openStatus = Effect.fnUntraced(function* (pane: string, ctx: ExtensionContext) {
  const scope = yield* Scope.make();
  const transport = new TmuxStatus(pane);
  const set = yield* Scope.provide(
    makeStatusPublisher(
      {
        publish: ({ state, revision }) =>
          Effect.tryPromise(async () => {
            const color = ctx.ui.theme.colors[statusDefinitions[state].role];
            const value = color.kind === "indexed" ? `colour${color.index}` : colorToHex(color);
            await transport.update(state, value, revision);
          }),
        close: Effect.tryPromise(() => transport.close()),
      },
      poll,
    ),
    scope,
  );
  return { set, close: Scope.close(scope, Exit.void) };
});

export function bindSessionStatus(pi: Pick<ExtensionAPI, "on">): void {
  const lifecycle = Semaphore.makeUnsafe(1);
  let status: Effect.Success<ReturnType<typeof openStatus>> | undefined;
  let runActive = false;
  let result: Exclude<StatusState, "running"> = "done";

  const close = Effect.suspend(() => {
    const closing = status;
    status = undefined;
    return closing?.close ?? Effect.void;
  });
  pi.on("session_start", (_event, ctx) =>
    Effect.runPromise(
      lifecycle.withPermit(
        Effect.gen(function* () {
          yield* close;
          runActive = false;
          result = "done";
          const pane = process.env.TMUX_PANE;
          if (ctx.mode !== "tui" || !process.env.TMUX || !pane || !/^%\d+$/.test(pane)) return;
          status = yield* openStatus(pane, ctx);
        }),
      ),
    ),
  );

  const running = () => {
    runActive = true;
    result = "done";
    status?.set("running");
  };
  pi.on("before_agent_start", running);
  pi.on("agent_start", running);
  pi.on("message_end", ({ message }) => {
    if (message.role === "assistant") {
      switch (message.stopReason) {
        case "error":
          result = "error";
          break;
        case "aborted":
          result = "idle";
          break;
        default:
          result = "done";
      }
    }
  });
  pi.on("session_before_compact", () => {
    status?.set("running");
  });
  pi.on("session_compact", (event) => {
    if (!runActive && !event.willRetry) status?.set("done");
  });
  pi.on("session_compact_failed", (event) => {
    result = event.aborted ? "idle" : "error";
    if (!runActive && !event.willRetry) status?.set(result);
  });
  pi.on("agent_settled", (event, ctx) => {
    runActive = false;
    status?.set(event.aborted ? "idle" : result);
    if (ctx.mode === "tui") process.stdout.write("\u0007");
  });
  pi.on("session_shutdown", () => Effect.runPromise(lifecycle.withPermit(close)));
}
