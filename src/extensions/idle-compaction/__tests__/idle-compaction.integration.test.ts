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
import { bindIdleCompaction, SUMMARY_REQUEST_PATH } from "../idle-compaction";

// An 11-second cache lifetime keeps the real-timer wait short: summary at ~3s, compaction at ~19s.
const PROMPT_CACHE_SECONDS = 11;

it("persists a native compaction entry built from the summary written before the cache expired", async () => {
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
      (pi) =>
        bindIdleCompaction(pi, {
          settings: () => ({ enabled: true, minContextTokens: 1 }),
          now: Date.now,
        }),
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

  const requests: TranscriptContext[] = [];
  faux.setResponses([
    fauxAssistantMessage("Launcher fixed."),
    (context) => {
      requests.push(context);
      return fauxAssistantMessage("Docs updated.");
    },
    (context) => {
      requests.push(context);
      return fauxAssistantMessage("## Goal\nDefault the launcher to long cache retention.");
    },
  ]);
  await session.prompt("Fix the launcher.");
  await session.prompt("Update the docs.");

  await vi.waitFor(
    () => {
      expect(sessionManager.getEntries().some((entry) => entry.type === "compaction")).toBe(true);
    },
    { timeout: 30_000, interval: 250 },
  );

  // The summary request starts with the last agent request, which is the cached prefix, then adds
  // that request's reply and the instruction.
  const [lastRequest, summaryRequest] = requests;
  const prefix = lastRequest?.messages ?? [];
  expect(summaryRequest?.messages.slice(0, prefix.length)).toEqual(prefix);
  expect(summaryRequest?.messages.slice(prefix.length)).toMatchObject([
    { role: "assistant", content: [{ text: "Docs updated." }] },
    { role: "user", content: [{ text: readFileSync(SUMMARY_REQUEST_PATH, "utf8") }] },
  ]);

  const compaction = sessionManager.getEntries().find((entry) => entry.type === "compaction");
  expect(compaction).toMatchObject({
    summary: expect.stringContaining("Default the launcher to long cache retention."),
    fromHook: true,
  });
}, 45_000);
