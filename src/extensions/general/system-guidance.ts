import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getChildContext } from "../../packages/pi/child-context/child-context";

// Setup's managed-block markers keep personal text separate on disk; the model has no use for them.
const MANAGED_BLOCK_MARKER = /^<!-- pi-env:[\w-]+:(?:start|end) -->\n?/gm;

export function stripManagedBlockMarkers(text: string): string {
  return text.replace(MANAGED_BLOCK_MARKER, "").trim();
}

export function bindSystemGuidance(pi: Pick<ExtensionAPI, "on">): void {
  const root = !getChildContext();
  let rootGuidance = "";
  if (root) {
    pi.on("session_start", async () => {
      rootGuidance = "";
      try {
        const text = await readFile(join(getAgentDir(), "APPEND_SYSTEM_ROOT.md"), "utf8");
        rootGuidance = stripManagedBlockMarkers(text);
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      }
    });
  }

  pi.on("before_agent_start", (event) => {
    const options = event.systemPromptOptions;
    if (options.customPrompt) options.customPrompt = stripManagedBlockMarkers(options.customPrompt);
    options.appendSystemPrompt = stripManagedBlockMarkers(options.appendSystemPrompt);
    if (rootGuidance) options.sections["root_guidance"] = rootGuidance;
  });
}
