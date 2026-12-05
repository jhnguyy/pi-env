import { getAgentDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { getChildContext } from "../../packages/pi/child-context/child-context";

export function bindRootGuidance(pi: Pick<ExtensionAPI, "on">): void {
  if (getChildContext()) return;

  let guidance = "";
  pi.on("session_start", async () => {
    guidance = "";
    try {
      guidance = (await readFile(join(getAgentDir(), "APPEND_SYSTEM_ROOT.md"), "utf8")).trim();
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
    }
  });

  pi.on("before_agent_start", (event, ctx) => {
    if (guidance) {
      event.systemPromptOptions.sections["pi-env-root-guidance"] =
        `Pi session mode: ${ctx.mode}.\n\n${guidance}`;
    }
  });
}
