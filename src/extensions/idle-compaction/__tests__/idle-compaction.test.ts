import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Context, Model } from "@earendil-works/pi-ai";
import type {
  CompactOptions,
  ExtensionContext,
  ExtensionEvent,
  SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { bindIdleCompaction, SUMMARY_REQUEST_PATH } from "../idle-compaction";

const TTL_MS = 300_000;
// pi-ai's warmer decides at 90% of a 5-minute lifetime; the extension looks 2s later.
const PREPARE_AT_MS = 272_000;
// The summary request reads the cache, which keeps it warm for another lifetime.
const COLD_AT_MS = PREPARE_AT_MS + TTL_MS + 5_000;

const model = {
  id: "claude-test",
  name: "Claude test",
  provider: "anthropic",
  api: "anthropic-messages",
  baseUrl: "https://example.invalid",
  reasoning: false,
  input: ["text"],
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  contextWindow: 200_000,
  maxTokens: 64_000,
  promptCache: { short: 300, long: 3600 },
} satisfies Model<"anthropic-messages">;

const lastRequest: AgentMessage[] = [
  { role: "user", content: [{ type: "text", text: "Fix the launcher." }], timestamp: 1 },
];

const lastReply = summaryMessage("Launcher fixed.");

function summaryMessage(text: string): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "text", text }],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 10,
      output: 200,
      cacheRead: 80_000,
      cacheWrite: 0,
      totalTokens: 80_210,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
  };
}

type Handler = (event: ExtensionEvent, ctx: ExtensionContext) => unknown;

function harness(settings = { enabled: true, minContextTokens: 50_000 }) {
  const handlers = new Map<string, Handler[]>();
  const pi = {
    on(name: string, handler: unknown) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler as Handler]);
      return () => {};
    },
    getThinkingLevel: () => "off" as const,
  };
  bindIdleCompaction(pi, { settings: () => settings, now: Date.now });

  const state = { leafId: "leaf-1", idle: true, tokens: 120_000 };
  const requests: Context[] = [];
  const compactions: CompactOptions[] = [];
  const ctx = {
    cwd: "/repo",
    model,
    isIdle: () => state.idle,
    getContextUsage: () => ({ tokens: state.tokens, contextWindow: 200_000, percent: 60 }),
    sessionManager: { getLeafId: () => state.leafId, getSessionId: () => "session-1" },
    modelRegistry: {
      streamSimple: (_model: Model<"anthropic-messages">, context: Context) => {
        requests.push(context);
        return { result: async () => summaryMessage("## Goal\nFix the launcher.") };
      },
    },
    compact: (options: CompactOptions) => {
      compactions.push(options);
    },
  } as ExtensionContext;

  const emit = (event: ExtensionEvent) =>
    (handlers.get(event.type) ?? []).map((handler) => handler(event, ctx));

  const finishTurn = () => {
    state.idle = false;
    emit({ type: "agent_start" });
    emit({ type: "context_with_system", messages: lastRequest });
    emit({ type: "message_end", message: lastReply });
    state.idle = true;
    emit({ type: "agent_settled", aborted: false });
  };

  const compactEvent = (): SessionBeforeCompactEvent => ({
    type: "session_before_compact",
    reason: "manual",
    willRetry: false,
    branchEntries: [],
    preparation: {
      firstKeptEntryId: "kept-1",
      messagesToSummarize: [],
      turnPrefixMessages: [],
      isSplitTurn: false,
      tokensBefore: 120_000,
      fileOps: {
        read: new Set(["docs/setup.md", "setup/templates/pi-launcher.sh"]),
        written: new Set<string>(),
        edited: new Set(["setup/templates/pi-launcher.sh"]),
      },
      settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
    },
    signal: new AbortController().signal,
  });

  return { state, requests, compactions, emit, finishTurn, compactEvent };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.stubEnv("PI_CACHE_RETENTION", "short");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("summarizes from the warm cache before expiry and compacts with that summary once the cache is cold", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(PREPARE_AT_MS - 1);
  expect(session.requests).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.requests).toHaveLength(1);
  // The last request is the cached prefix; its reply and the instruction follow it.
  expect(session.requests[0]?.messages.slice(0, -1)).toEqual([...lastRequest, lastReply]);
  expect(session.requests[0]?.messages.at(-1)).toMatchObject({
    role: "user",
    content: [{ type: "text", text: readFileSync(SUMMARY_REQUEST_PATH, "utf8") }],
  });

  await vi.advanceTimersByTimeAsync(COLD_AT_MS - PREPARE_AT_MS - 1);
  expect(session.compactions).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.compactions).toHaveLength(1);

  const [result] = session.emit(session.compactEvent());
  expect(result).toMatchObject({
    compaction: {
      firstKeptEntryId: "kept-1",
      tokensBefore: 120_000,
      details: {
        readFiles: ["docs/setup.md"],
        modifiedFiles: ["setup/templates/pi-launcher.sh"],
      },
    },
  });
  expect(result).toMatchObject({
    compaction: {
      summary: expect.stringMatching(
        /^## Goal\nFix the launcher\.\n\n## Files\nModified:\n- setup\/templates\/pi-launcher\.sh\nRead:\n- docs\/setup\.md$/,
      ),
    },
  });
});

it("waits for the next warming decision when pi refreshes the cache", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(270_000);
  session.emit({
    type: "cache_warming_decision",
    action: "warm",
    warmCost: 0.02,
    missCost: 0.4,
    continuationProbability: 0.15,
  });
  await vi.advanceTimersByTimeAsync(PREPARE_AT_MS - 1);
  expect(session.requests).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.requests).toHaveLength(1);
});

it("keeps the warm context when the user returns before the cache expires", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(PREPARE_AT_MS);
  session.state.idle = false;
  session.state.leafId = "leaf-2";
  session.emit({ type: "agent_start" });
  await vi.advanceTimersByTimeAsync(TTL_MS);
  expect(session.compactions).toHaveLength(0);
});

it("compacts an idle period only once", async () => {
  const session = harness();
  session.finishTurn();
  await vi.advanceTimersByTimeAsync(COLD_AT_MS);
  expect(session.compactions).toHaveLength(1);

  // A settle that reports the same leaf, before compaction appends its entry, must not schedule another one.
  session.emit({ type: "agent_settled", aborted: false });
  await vi.advanceTimersByTimeAsync(COLD_AT_MS);
  expect(session.compactions).toHaveLength(1);
});

it("leaves sessions alone when disabled or below the context threshold", async () => {
  const disabled = harness({ enabled: false, minContextTokens: 50_000 });
  disabled.finishTurn();
  const small = harness({ enabled: true, minContextTokens: 200_000 });
  small.finishTurn();

  await vi.advanceTimersByTimeAsync(COLD_AT_MS);
  expect(disabled.requests).toHaveLength(0);
  expect(disabled.compactions).toHaveLength(0);
  expect(small.compactions).toHaveLength(0);
});
