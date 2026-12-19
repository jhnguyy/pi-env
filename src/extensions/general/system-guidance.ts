import {
  getAgentDir,
  getPackageDir,
  type ExtensionAPI,
  type NormalizedBuildSystemPromptOptions,
} from "@earendil-works/pi-coding-agent";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import { getChildContext } from "../../packages/pi/child-context/child-context";

// Setup's managed-block markers keep personal text separate on disk; the model has no use for them.
const MANAGED_BLOCK_MARKER = /^<!-- pi-env:[\w-]+:(?:start|end) -->\r?\n?/gm;
const TOOLS_PLACEHOLDER = "{{tools}}";
const TOOLS_PLACEHOLDER_BLOCK = /\n*\{\{tools\}\}\n*/;

type ToolPromptOptions = Pick<
  NormalizedBuildSystemPromptOptions,
  "selectedTools" | "hiddenTools" | "toolSnippets" | "toolGuidelines" | "promptGuidelines"
>;

function stripManagedBlockMarkersPreservingWhitespace(text: string): string {
  return text.replace(MANAGED_BLOCK_MARKER, "");
}

export function stripManagedBlockMarkers(text: string): string {
  return stripManagedBlockMarkersPreservingWhitespace(text).trim();
}

function normalizeGuideline(text: string): string {
  return text.trim().replace(/^-\s+/, "").trim();
}

export function buildToolBullets(options: ToolPromptOptions): string[] {
  const hidden = new Set(options.hiddenTools);
  const declaredTools = options.selectedTools.filter((name) => !hidden.has(name));
  const bullets: string[] = [];
  const seen = new Set<string>();
  const addBullet = (text: string | undefined): void => {
    if (!text) return;
    const normalized = normalizeGuideline(text);
    if (!normalized || seen.has(normalized)) return;
    seen.add(normalized);
    bullets.push(`- ${normalized}`);
  };

  for (const name of declaredTools) {
    const snippet = options.toolSnippets[name]?.trim();
    if (snippet) addBullet(`${name}: ${snippet}`);
  }

  for (const name of declaredTools) {
    for (const guideline of options.toolGuidelines[name] ?? []) {
      addBullet(guideline);
    }
  }
  for (const guideline of options.promptGuidelines) {
    addBullet(guideline);
  }

  return bullets;
}

export function applyToolsSection(customPrompt: string, options: ToolPromptOptions): string {
  if (!customPrompt.includes(TOOLS_PLACEHOLDER)) return customPrompt;
  const bullets = buildToolBullets(options);
  if (bullets.length === 0) {
    return customPrompt
      .replace(TOOLS_PLACEHOLDER_BLOCK, (match) =>
        match.startsWith("\n") && match.endsWith("\n") ? "\n\n" : "",
      )
      .trim();
  }
  const section = `<tools>\n${bullets.join("\n")}\n</tools>`;
  return customPrompt.replace(TOOLS_PLACEHOLDER, () => section);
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
      const prompt = stripManagedBlockMarkers(options.customPrompt).replaceAll(
        "{{pi_package_dir}}",
        piPackageDir,
      );
      options.customPrompt = applyToolsSection(prompt, options);
    }
    options.appendSystemPrompt = stripManagedBlockMarkers(options.appendSystemPrompt);
    options.contextFiles = options.contextFiles
      .map((file) => ({
        ...file,
        content: stripManagedBlockMarkersPreservingWhitespace(file.content),
      }))
      .filter((file) => file.content.trim().length > 0);
    if (rootGuidance) options.sections["root_guidance"] = rootGuidance;
  });
}
