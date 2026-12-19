import { Schema } from "effect";

import { decodeSettingsBlockSync } from "../../packages/pi/settings/settings";

export const SubagentSessionStorage = {
  Nested: "nested",
  Sibling: "sibling",
} as const;
export type SubagentSessionStorage =
  (typeof SubagentSessionStorage)[keyof typeof SubagentSessionStorage];

/** Maximum 32-bit signed integer delay accepted by Node's setTimeout without clamping to 1ms. */
export const MAX_SUBAGENT_RUN_MS = 2_147_483_647;

export const DEFAULT_SUBAGENT_LIMITS = {
  maxConcurrentRuns: 4,
  maxPendingRuns: 16,
  maxRetainedJobs: 32,
  maxResultBytes: 50 * 1024,
  maxRunMs: 30 * 60 * 1000,
} as const;

export const DEFAULT_SUBAGENT_CONFIG = {
  ...DEFAULT_SUBAGENT_LIMITS,
  sessionStorage: SubagentSessionStorage.Nested,
} as const;

export const SubagentSettingsSchema = Schema.Struct({
  maxConcurrentRuns: Schema.optionalKey(Schema.Number),
  maxPendingRuns: Schema.optionalKey(Schema.Number),
  maxRetainedJobs: Schema.optionalKey(Schema.Number),
  maxResultBytes: Schema.optionalKey(Schema.Number),
  maxRunMs: Schema.optionalKey(Schema.Number),
  sessionStorage: Schema.optionalKey(Schema.Literals(["nested", "sibling"])),
});

export interface SubagentRuntimeConfig {
  readonly maxConcurrentRuns: number;
  readonly maxPendingRuns: number;
  readonly maxRetainedJobs: number;
  readonly maxResultBytes: number;
  readonly maxRunMs: number;
  readonly sessionStorage: SubagentSessionStorage;
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

export function resolveSubagentRuntimeConfig(
  settings: typeof SubagentSettingsSchema.Type,
): SubagentRuntimeConfig {
  return {
    maxConcurrentRuns: positiveInteger(
      settings.maxConcurrentRuns,
      DEFAULT_SUBAGENT_LIMITS.maxConcurrentRuns,
    ),
    maxPendingRuns: positiveInteger(
      settings.maxPendingRuns,
      DEFAULT_SUBAGENT_LIMITS.maxPendingRuns,
    ),
    maxRetainedJobs: positiveInteger(
      settings.maxRetainedJobs,
      DEFAULT_SUBAGENT_LIMITS.maxRetainedJobs,
    ),
    maxResultBytes: positiveInteger(
      settings.maxResultBytes,
      DEFAULT_SUBAGENT_LIMITS.maxResultBytes,
    ),
    maxRunMs: Math.min(
      positiveInteger(settings.maxRunMs, DEFAULT_SUBAGENT_LIMITS.maxRunMs),
      MAX_SUBAGENT_RUN_MS,
    ),
    sessionStorage: settings.sessionStorage ?? DEFAULT_SUBAGENT_CONFIG.sessionStorage,
  };
}

export function loadSubagentRuntimeConfig(settings: unknown): SubagentRuntimeConfig {
  const decoded = decodeSettingsBlockSync(settings, "subagent", SubagentSettingsSchema);
  return resolveSubagentRuntimeConfig(decoded);
}
