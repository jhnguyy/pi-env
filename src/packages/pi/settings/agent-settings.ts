import { Effect, Schema } from "effect";

const StringArraySchema = Schema.mutable(Schema.Array(Schema.String));
const AgentSettingsSchema = Schema.Struct({
  modelAnnotations: Schema.optionalKey(Schema.Record(Schema.String, StringArraySchema)),
  extensions: Schema.optionalKey(StringArraySchema),
});

export function readModelAnnotations(settings: unknown): Record<string, string[]> {
  return Effect.runSync(
    Schema.decodeUnknownEffect(AgentSettingsSchema)(settings).pipe(
      Effect.map(({ modelAnnotations }) => modelAnnotations ?? {}),
      Effect.orElseSucceed(() => ({})),
    ),
  );
}
