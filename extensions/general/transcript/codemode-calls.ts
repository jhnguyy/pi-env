import type { CodemodeToolDetails } from "@earendil-works/pi-coding-agent";
import { Schema } from "effect";
import { isObject } from "../../_shared/object";

export type CodemodeChild = Omit<CodemodeToolDetails["calls"][number], "id">;

const isChildCall: (call: unknown) => call is CodemodeChild = Schema.is(
  Schema.Struct({
    name: Schema.String,
    args: Schema.String,
    status: Schema.Literals(["running", "ok", "error", "cancelled"]),
    durationMs: Schema.optional(Schema.Number),
    error: Schema.optional(Schema.String),
    cost: Schema.optional(Schema.Number),
  }),
);

export function codemodeCalls(details: unknown): CodemodeChild[] {
  return isObject(details) && Array.isArray(details.calls) ? details.calls.filter(isChildCall) : [];
}
