import { getAgentDir, getPackageDir, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getChildContext } from "../../packages/pi/child-context/child-context";

// Setup's managed-block markers keep personal text separate on disk; the model has no use for them.
const MANAGED_BLOCK_MARKER = /^<!-- pi-env:[\w-]+:(?:start|end) -->\n?/gm;

export function stripManagedBlockMarkers(text: string): string {
  return text.replace(MANAGED_BLOCK_MARKER, "").trim();
}

// A checkout's own copy of pi can answer getPackageDir(), so prefer the running entry script's package.
async function runningPiPackageDir(): Promise<string> {
  if (process.env.PI_PACKAGE_DIR) return process.env.PI_PACKAGE_DIR;
  let dir = process.argv[1] ? dirname(await realpath(process.argv[1]).catch(() => "/")) : "/";
  for (; dir !== dirname(dir); dir = dirname(dir)) {
    const name = await readFile(join(dir, "package.json"), "utf8")
      .then((text) => (JSON.parse(text) as { name?: unknown }).name)
      .catch(() => undefined);
    if (name === "@earendil-works/pi-coding-agent") return dir;
  }
  return getPackageDir();
}

export function bindSystemGuidance(pi: Pick<ExtensionAPI, "on">): void {
  const root = !getChildContext();
  let rootGuidance = "";
  let piPackageDir = getPackageDir();
  pi.on("session_start", async () => {
    piPackageDir = await runningPiPackageDir();
  });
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
    if (options.customPrompt) {
      options.customPrompt = stripManagedBlockMarkers(options.customPrompt).replaceAll(
        "{{pi_package_dir}}",
        piPackageDir,
      );
    }
    options.appendSystemPrompt = stripManagedBlockMarkers(options.appendSystemPrompt);
    if (rootGuidance) options.sections["root_guidance"] = rootGuidance;
  });
}
