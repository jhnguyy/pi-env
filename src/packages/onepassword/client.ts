// Effect RPC, sockets, and child processes are unstable modules; recheck this file on Effect upgrades.
/** @effect-diagnostics unstableApiUsage:skip-file */
import { NodeSocket } from "@effect/platform-node";
import { Effect, Layer, Stream } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Protocol from "./protocol";

// The shim passes "--" before op's arguments.
const args = process.argv.slice(3);

const program = Effect.gen(function* () {
  const client = yield* RpcClient.make(Protocol.Rpcs);
  let code = 1;
  yield* client
    .Run({
      token: process.env[Protocol.BrokerEnv.Token] ?? "",
      args,
      cwd: process.cwd(),
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          (entry): entry is [string, string] => entry[1] !== undefined,
        ),
      ),
    })
    .pipe(
      Stream.runForEach((output) => {
        if (output._tag === "Exit") return Effect.sync(() => (code = output.code));
        const target = output._tag === "Stdout" ? process.stdout : process.stderr;
        // Waiting for each write keeps a slow reader from losing output still queued at exit.
        return Effect.callback<void>((resume) => {
          target.write(output.data, () => resume(Effect.void));
        });
      }),
    );
  return code;
}).pipe(
  Effect.catch((error) =>
    Effect.sync(() => (process.stderr.write(`pi-env op broker: ${error.message}\n`), 1)),
  ),
  Effect.scoped,
  Effect.provide(
    RpcClient.layerProtocolSocket().pipe(
      Layer.provide(NodeSocket.layerNet({ path: process.env[Protocol.BrokerEnv.Socket] ?? "" })),
      Layer.provide(RpcSerialization.layerNdjson),
    ),
  ),
);

// Setting exitCode instead of calling process.exit lets Node finish writing piped output.
void Effect.runPromise(program).then((code) => {
  process.exitCode = code;
});
