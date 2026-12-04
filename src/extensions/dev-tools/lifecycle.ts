import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { PiEvent } from "../../packages/pi/tool-adapter/agent-tools";

export function registerDevToolsLifecycle(pi: ExtensionAPI): void {
  pi.on(PiEvent.Context, (event) => ({
    messages: event.messages.filter(
      (message) => (message as { customType?: string }).customType !== "dev-tools-agent-end",
    ),
  }));
}
