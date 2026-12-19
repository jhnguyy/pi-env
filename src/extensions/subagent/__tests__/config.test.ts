import { Schema } from "effect";
import { describe, expect, it } from "vitest";

import {
  MAX_SUBAGENT_RUN_MS,
  resolveSubagentRuntimeConfig,
  SubagentSessionStorage,
  SubagentSettingsSchema,
} from "../config";

describe("subagent session storage configuration", () => {
  it("accepts sibling storage as a compatibility override", () => {
    const settings = Schema.decodeUnknownSync(SubagentSettingsSchema)({
      sessionStorage: "sibling",
    });

    expect(resolveSubagentRuntimeConfig(settings).sessionStorage).toBe(
      SubagentSessionStorage.Sibling,
    );
  });

  it("caps maxRunMs within Node setTimeout bounds", () => {
    const oversized = Schema.decodeUnknownSync(SubagentSettingsSchema)({
      maxRunMs: MAX_SUBAGENT_RUN_MS + 100_000,
    });
    expect(resolveSubagentRuntimeConfig(oversized).maxRunMs).toBe(MAX_SUBAGENT_RUN_MS);

    const normal = Schema.decodeUnknownSync(SubagentSettingsSchema)({
      maxRunMs: 60_000,
    });
    expect(resolveSubagentRuntimeConfig(normal).maxRunMs).toBe(60_000);
  });
});
