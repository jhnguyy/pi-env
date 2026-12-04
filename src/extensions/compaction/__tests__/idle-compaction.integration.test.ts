import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider, type TranscriptContext } from "@earendil-works/pi-ai";
import {
  createAgentSession,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished, vi } from "vitest";
import { bindIdleCompaction } from "../idle-compaction";
import { bindCompactionSummary, PROMPTS_DIR } from "../summary";

// An 11-second cache lifetime keeps the real-timer wait short: compaction at ~16s.
const PROMPT_CACHE_SECONDS = 11;

it("compacts an idle session through pi with the template summary and no file lists", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-idle-compaction-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  vi.stubEnv("PI_TELEMETRY", "0");
  vi.stubEnv("PI_CACHE_RETENTION", "short");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const faux = fauxProvider();
  const model = faux.getModel();
  model.promptCache = { short: PROMPT_CACHE_SECONDS };
  const modelRuntime = await ModelRuntime.create({
    authPath: join(root, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const settingsManager = SettingsManager.inMemory({
    compaction: { enabled: false, keepRecentTokens: 1 },
    cacheWarming: "off",
  });
  const resourceLoader = new DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    extensionFactories: [
      (pi) => {
        bindCompactionSummary(pi);
        bindIdleCompaction(pi, {
          settings: () => ({ enabled: true, minContextTokens: 1 }),
          now: Date.now,
        });
      },
    ],
  });
  await resourceLoader.reload();
  const sessionManager = SessionManager.inMemory(root);
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    modelRuntime,
    model,
    resourceLoader,
    settingsManager,
    sessionManager,
  });
  onTestFinished(() => session.dispose());
  await session.bindExtensions({ mode: "print" });

  const systemPrompt = readFileSync(join(PROMPTS_DIR, "system.md"), "utf8").trim();
  const summaryRequests: TranscriptContext[] = [];
  // Pi's cache warmer also replays requests against the short test lifetime, so answer by request kind.
  const respond = (context: TranscriptContext) => {
    if (!JSON.stringify(context.messages).includes(JSON.stringify(systemPrompt).slice(1, -1))) {
      return fauxAssistantMessage("ok");
    }
    summaryRequests.push(context);
    return fauxAssistantMessage("## Goal\nDefault the launcher to long cache retention.");
  };
  faux.setResponses(Array.from({ length: 10 }, () => respond));
  await session.prompt("Fix the launcher.");
  await session.prompt("Update the docs.");

  await vi.waitFor(
    () => {
      expect(sessionManager.getEntries().some((entry) => entry.type === "compaction")).toBe(true);
    },
    { timeout: 25_000, interval: 250 },
  );

  // With a 1-token keep budget pi splits the last turn: a history summary and a turn-prefix summary, merged.
  const template = (name: string) =>
    JSON.stringify(readFileSync(join(PROMPTS_DIR, `${name}.md`), "utf8").trim()).slice(1, -1);
  const [history, prefix] = summaryRequests.map((context) => JSON.stringify(context.messages));
  expect(history).toContain(template("summary"));
  expect(history).toContain("Fix the launcher.");
  expect(prefix).toContain(template("turn-prefix"));
  const goal = "## Goal\nDefault the launcher to long cache retention.";
  const compaction = sessionManager.getEntries().find((entry) => entry.type === "compaction");
  expect(compaction).toMatchObject({
    summary: `${goal}\n\n---\n\n**Turn Context (split turn):**\n\n${goal}`,
    fromHook: true,
  });
  expect(JSON.stringify(compaction)).not.toContain("<read-files>");
}, 40_000);
