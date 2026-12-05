/** @effect-diagnostics unstableApiUsage:skip-file */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

export const BrokerEnv = { Socket: "PI_ENV_OP_BROKER", Token: "PI_ENV_OP_BROKER_TOKEN" } as const;

export const Stdout = Schema.TaggedStruct("Stdout", { data: Schema.Uint8ArrayFromBase64 });
export const Stderr = Schema.TaggedStruct("Stderr", { data: Schema.Uint8ArrayFromBase64 });
export const Exit = Schema.TaggedStruct("Exit", { code: Schema.Int });
export const Output = Schema.Union([Stdout, Stderr, Exit]);
export type Output = typeof Output.Type;

export class BrokerRefused extends Schema.TaggedError<BrokerRefused>()("BrokerRefused", {
  message: Schema.String,
}) {}

export class Rpcs extends RpcGroup.make(
  Rpc.make("Run", {
    payload: {
      token: Schema.String,
      args: Schema.Array(Schema.String),
      cwd: Schema.String,
      env: Schema.Record(Schema.String, Schema.String),
      stdin: Schema.optionalKey(Schema.Uint8ArrayFromBase64),
    },
    success: Output,
    error: BrokerRefused,
    stream: true,
  }),
) {}
