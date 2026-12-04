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

// An 11-second cache lifetime keeps the real-timer wait short: Pi's warmer decides at 1s, compaction follows.
const PROMPT_CACHE_SECONDS = 11;

it("compacts an idle session before expiry with a summary that replays the cached conversation", async () => {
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
        const idle = bindIdleCompaction(pi, {
          settings: () => ({ enabled: true, minContextTokens: 1 }),
          now: Date.now,
        });
        bindCompactionSummary(pi, idle.warmConversation);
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

  const template = readFileSync(join(PROMPTS_DIR, "summary.md"), "utf8").trim();
  const agentRequests: TranscriptContext[] = [];
  const summaryRequests: TranscriptContext[] = [];
  // Pi's cache warmer also replays requests against the short test lifetime, so answer by request kind.
  const respond = (context: TranscriptContext) => {
    const last = JSON.stringify(context.messages.at(-1));
    if (last.includes(JSON.stringify(template).slice(1, -1))) {
      summaryRequests.push(context);
      return fauxAssistantMessage("## Goal\nDefault the launcher to long cache retention.");
    }
    agentRequests.push(context);
    return fauxAssistantMessage(last.includes("Update the docs.") ? "Docs updated." : "ok");
  };
  faux.setResponses(Array.from({ length: 10 }, () => respond));
  await session.prompt("Fix the launcher.");
  await session.prompt("Update the docs.");
  const lastAgentRequest = [...agentRequests]
    .reverse()
    .find((context) => JSON.stringify(context.messages.at(-1)).includes("Update the docs."));

  await vi.waitFor(
    () => {
      expect(sessionManager.getEntries().some((entry) => entry.type === "compaction")).toBe(true);
    },
    { timeout: 15_000, interval: 100 },
  );

  // The summary request starts with the last agent request, which is the cached prefix.
  const prefix = lastAgentRequest?.messages ?? [];
  expect(summaryRequests).toHaveLength(1);
  expect(summaryRequests[0]?.messages.slice(0, prefix.length)).toEqual(prefix);
  expect(summaryRequests[0]?.messages.slice(prefix.length)).toMatchObject([
    { role: "assistant", content: [{ text: "Docs updated." }] },
    // With a 1-token keep budget pi keeps only the last message, so the note names one.
    {
      role: "user",
      content: [
        { text: expect.stringMatching(/The last message above stays in context verbatim/) },
      ],
    },
  ]);
  // Another full cache lifetime passes without a second compaction.
  await new Promise((resolve) => setTimeout(resolve, (PROMPT_CACHE_SECONDS + 2) * 1000));
  const compactions = sessionManager.getEntries().filter((entry) => entry.type === "compaction");
  expect(compactions).toHaveLength(1);
  const compaction = compactions[0];
  expect(compaction).toMatchObject({
    summary: "## Goal\nDefault the launcher to long cache retention.",
    fromHook: true,
  });
}, 60_000);
