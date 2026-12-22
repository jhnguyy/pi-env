// Effect RPC, sockets, and child processes are unstable modules; recheck this file on Effect upgrades.
/** @effect-diagnostics unstableApiUsage:skip-file */
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants as osConstants, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { NodeServices, NodeSocketServer } from "@effect/platform-node";
import { Effect, Exit, Layer, Scope, Stream } from "effect";
import type { PlatformError } from "effect/PlatformError";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { RpcSerialization, RpcServer } from "effect/rpc";
import * as Protocol from "./protocol";

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Calls that can open /dev/tty already share the terminal authorization, and calls with a service
 * account or session token need none, so both run op directly. /dev/fd paths from process
 * substitution only exist in the caller, so those run directly too.
 * Node parses some flags, such as --env-file, even after the script, hence the "--".
 */
function shimScript(realOp: string, node: string, client: string): string {
  return `#!/bin/sh
if [ -n "$${Protocol.BrokerEnv.Socket}" ] && [ -z "$OP_SERVICE_ACCOUNT_TOKEN" ] &&
  ! env | grep -q '^OP_SESSION_' && ! (: </dev/tty) 2>/dev/null; then
  case " $* " in
    *" /dev/fd/"* | *"=/dev/fd/"*) ;;
    *) exec ${shellQuote(node)} ${shellQuote(client)} -- "$@" ;;
  esac
fi
exec ${shellQuote(realOp)} "$@"
`;
}

// Effect reports a signal death only as the cause's message; shells report it as 128 + the signal number.
function signalExitCode(error: PlatformError): number | undefined {
  const name = /receipt of signal: '(\w+)'/.exec(String(error.reason.cause))?.[1];
  const number = name ? osConstants.signals[name as NodeJS.Signals] : undefined;
  return number === undefined ? undefined : 128 + number;
}

function handlers(realOp: string, token: string, running: Set<number>) {
  const isToken = (offered: string) =>
    offered.length === token.length && timingSafeEqual(Buffer.from(offered), Buffer.from(token));
  return Protocol.Rpcs.toLayer({
    Run: (request) => {
      if (!isToken(request.token))
        return Stream.fail(new Protocol.BrokerRefused({ message: "invalid token" }));
      const {
        [Protocol.BrokerEnv.Socket]: _socket,
        [Protocol.BrokerEnv.Token]: _token,
        ...env
      } = request.env;
      return Stream.unwrap(
        Effect.gen(function* () {
          const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
          // Not detached: op derives its authorization session from Pi's controlling terminal.
          const handle = yield* spawner.spawn(
            ChildProcess.make(realOp, request.args, {
              cwd: request.cwd,
              env,
              extendEnv: false,
              detached: false,
              stdin: request.stdin ? Stream.make(request.stdin) : "ignore",
            }),
          );
          running.add(handle.pid);
          yield* Effect.addFinalizer(() => Effect.sync(() => running.delete(handle.pid)));
          const output = Stream.merge(
            Stream.map(handle.stdout, (data) => Protocol.Stdout.make({ data })),
            Stream.map(handle.stderr, (data) => Protocol.Stderr.make({ data })),
          );
          const exit = Stream.fromEffect(
            handle.exitCode.pipe(
              Effect.map((code) => Protocol.Exit.make({ code: Number(code) })),
              Effect.catch((error) => {
                const code = signalExitCode(error);
                return code === undefined
                  ? Effect.fail(error)
                  : Effect.succeed(Protocol.Exit.make({ code }));
              }),
            ),
          );
          return Stream.concat(output, exit);
        }),
      ).pipe(
        Stream.catch((error) =>
          Stream.fail(new Protocol.BrokerRefused({ message: String(error) })),
        ),
      );
    },
  }).pipe(Layer.provide(NodeServices.layer));
}

export interface Broker {
  readonly shimDir: string;
  /** Variables that route a child's `op` calls through this broker. */
  readonly env: Record<string, string>;
  close(): Promise<void>;
  /** For process exit, which cannot wait for `close`: stops running op calls and removes the shim. */
  closeSync(): void;
}

export async function startBroker(options: {
  realOp: string;
  node: string;
  client: string;
}): Promise<Broker> {
  const shimDir = mkdtempSync(join(tmpdir(), "pi-env-op-"));
  const socketPath = join(shimDir, "broker.sock");
  const token = randomBytes(32).toString("hex");
  const running = new Set<number>();
  writeFileSync(join(shimDir, "op"), shimScript(options.realOp, options.node, options.client), {
    mode: 0o700,
  });

  const server = RpcServer.layer(Protocol.Rpcs).pipe(
    Layer.provide(handlers(options.realOp, token, running)),
    Layer.provide(RpcServer.layerProtocolSocketServer),
    Layer.provide(RpcSerialization.layerNdjson),
    Layer.provide(NodeSocketServer.layer({ path: socketPath })),
  );
  // Building the layer completes once the socket listens; closing the scope stops the server and any op it runs.
  const scope = Scope.makeUnsafe();
  await Effect.runPromise(Layer.buildWithScope(server, scope));
  return {
    shimDir,
    env: { [Protocol.BrokerEnv.Socket]: socketPath, [Protocol.BrokerEnv.Token]: token },
    async close() {
      await Effect.runPromise(Scope.close(scope, Exit.void));
      rmSync(shimDir, { recursive: true, force: true });
    },
    closeSync() {
      for (const pid of running) {
        try {
          process.kill(pid, "SIGTERM");
        } catch {
          /* already gone */
        }
      }
      rmSync(shimDir, { recursive: true, force: true });
    },
  };
}

function hasControllingTerminal(): boolean {
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string, path: string): string | undefined {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      /* keep looking */
    }
  }
  return undefined;
}

// Child sessions load extensions in the same process; one broker serves them all.
const key = Symbol.for("pi-env.onepassword-broker");
const shared = globalThis as typeof globalThis & { [key]?: Promise<unknown> };

/** Route this process's children's `op` calls through its terminal, when it has one and `op` exists. */
export function installBroker(options: { node: string; client: string }): void {
  shared[key] ??= (async () => {
    const realOp = findOnPath("op", process.env.PATH ?? "");
    if (process.platform === "win32" || !realOp || !hasControllingTerminal()) return;
    const broker = await startBroker({ realOp, ...options });
    Object.assign(process.env, broker.env, {
      PATH: `${broker.shimDir}${delimiter}${process.env.PATH ?? ""}`,
    });
    process.once("exit", () => broker.closeSync());
  })().catch(() => undefined);
}
