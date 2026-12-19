import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Schema } from "effect";
import { decodeSettingsBlockSync } from "../../packages/pi/settings/settings";
import { bindIdleCompaction, type IdleCompactionSettings } from "./idle-compaction";
import { bindCompactionSummary } from "./summary";

const DEFAULT_MIN_CONTEXT_TOKENS = 50_000;

const Settings = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  minContextTokens: Schema.optionalKey(Schema.Int.pipe(Schema.check(Schema.isGreaterThan(0)))),
});

function readSettings(pi: Pick<ExtensionAPI, "getSettings">): IdleCompactionSettings {
  const settings = decodeSettingsBlockSync(pi.getSettings(), "idleCompaction", Settings);
  return {
    enabled: settings.enabled ?? false,
    minContextTokens: settings.minContextTokens ?? DEFAULT_MIN_CONTEXT_TOKENS,
  };
}

export default function (pi: ExtensionAPI): void {
  const idle = bindIdleCompaction(pi, { settings: () => readSettings(pi), now: Date.now });
  bindCompactionSummary(pi, idle.warmConversation);
}
