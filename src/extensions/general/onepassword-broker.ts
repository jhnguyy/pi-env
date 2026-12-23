import { resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Effect, Schema } from "effect";
import { installBroker } from "../../packages/onepassword/broker";
import { resolveNodeCommand } from "../../packages/process/platform";
import {
  decodeGlobalSettingsBlockEffect,
  decodeSettingsBlockEffect,
  defaultGlobalSettingsEnv,
  type GlobalSettingsEnv,
} from "../../packages/pi/settings/settings";
import * as AgentTools from "../../packages/pi/tool-adapter/agent-tools";

const Settings = Schema.Struct({ onePasswordBroker: Schema.optionalKey(Schema.Boolean) });

export function bindOnePasswordBroker(
  pi: Pick<ExtensionAPI, "on" | "getSettings">,
  install: () => void = () =>
    installBroker({ node: resolveNodeCommand(), client: resolve(__dirname, "op-client.js") }),
  globalSettings: GlobalSettingsEnv = defaultGlobalSettingsEnv,
): void {
  pi.on(AgentTools.PiEvent.SessionStart, () => {
    // A project may turn the broker off but cannot turn it on against the user's global setting.
    const enabled = Effect.all([
      decodeSettingsBlockEffect(pi.getSettings(), "general", Settings),
      decodeGlobalSettingsBlockEffect("general", Settings, globalSettings),
    ]).pipe(
      Effect.map((blocks) => blocks.every((block) => block.onePasswordBroker !== false)),
      Effect.orElseSucceed(() => false),
    );
    if (Effect.runSync(enabled)) install();
  });
}
