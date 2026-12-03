import { Effect, Schema } from "effect";
import { defaultSettingsEnv, loadSettingsSnapshotEffect, type SettingsEnv } from "./settings";

const StringArraySchema = Schema.mutable(Schema.Array(Schema.String));
const AgentSettingsSchema = Schema.Struct({
  modelAnnotations: Schema.optionalKey(Schema.Record(Schema.String, StringArraySchema)),
  extensions: Schema.optionalKey(StringArraySchema),
});

export function readModelAnnotations(
  cwd = process.cwd(),
  env: SettingsEnv = defaultSettingsEnv,
): Record<string, string[]> {
  return Effect.runSync(
    loadSettingsSnapshotEffect(cwd, env).pipe(
      Effect.flatMap(({ merged }) => Schema.decodeUnknownEffect(AgentSettingsSchema)(merged)),
      Effect.map(({ modelAnnotations }) => modelAnnotations ?? {}),
      Effect.orElseSucceed(() => ({})),
    ),
  );
}
