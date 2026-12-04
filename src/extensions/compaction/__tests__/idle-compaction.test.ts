import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Model } from "@earendil-works/pi-ai";
import type {
  CompactOptions,
  ExtensionContext,
  ExtensionEvent,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindIdleCompaction } from "../idle-compaction";

// Pi's warmer decides at 90% of a 5-minute lifetime; the trigger looks 2s later, still before expiry.
const TTL_MS = 300_000;
const DECIDE_AT_MS = 272_000;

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
const lastReply: AgentMessage = {
  role: "assistant",
  content: [{ type: "text", text: "Launcher fixed." }],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp: 2,
};

type Handler = (event: ExtensionEvent, ctx: ExtensionContext) => unknown;

function harness(settings = { enabled: true, minContextTokens: 50_000 }) {
  const handlers = new Map<string, Handler[]>();
  const idle = bindIdleCompaction(
    {
      on(name: string, handler: unknown) {
        handlers.set(name, [...(handlers.get(name) ?? []), handler as Handler]);
        return () => {};
      },
    },
    { settings: () => settings, now: Date.now },
  );

  const state = {
    idle: true,
    tokens: 120_000 as number | null,
    branch: [{ type: "message", id: "leaf-1" }],
  };
  // What the summary step would see when pi runs session_before_compact for each compaction.
  const compactions: (AgentMessage[] | undefined)[] = [];
  const ctx = {
    cwd: "/repo",
    model,
    isIdle: () => state.idle,
    getContextUsage: () => ({ tokens: state.tokens, contextWindow: 200_000, percent: 60 }),
    sessionManager: { getBranch: () => state.branch },
    compact: (options: CompactOptions) => {
      compactions.push(idle.warmConversation());
      // Pi appends the compaction entry and reports no token count until the next response.
      state.branch = [...state.branch, { type: "compaction", id: "compaction-1" }];
      state.tokens = null;
      options.onComplete?.({ summary: "", firstKeptEntryId: "kept-1", tokensBefore: 120_000 });
    },
  } as ExtensionContext;
  const emit = (event: ExtensionEvent) =>
    (handlers.get(event.type) ?? []).map((handler) => handler(event, ctx));

  const finishTurn = (aborted = false) => {
    state.idle = false;
    emit({ type: "agent_start" });
    emit({ type: "context_with_system", messages: lastRequest });
    emit({ type: "message_end", message: lastReply });
    state.idle = true;
    emit({ type: "agent_settled", aborted });
  };
  return { state, compactions, emit, finishTurn, idle };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.stubEnv("PI_CACHE_RETENTION", "short");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("compacts just before expiry with the cached conversation available to the summary", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(DECIDE_AT_MS - 1);
  expect(session.compactions).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.compactions).toEqual([[...lastRequest, lastReply]]);
  // Outside that compaction, no other compaction is told the cache is warm.
  expect(session.idle.warmConversation()).toBeUndefined();
});

it("uses the long lifetime under long retention", async () => {
  vi.stubEnv("PI_CACHE_RETENTION", "long");
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(3_242_000 - 1);
  expect(session.compactions).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.compactions).toHaveLength(1);
});

it("waits for the warmer's next decision when pi refreshes the cache", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(270_000);
  // Pi records each refresh as a usage entry, which moves the session leaf.
  session.state.branch = [...session.state.branch, { type: "usage", id: "warm-1" }];
  session.emit({
    type: "cache_warming_decision",
    action: "warm",
    warmCost: 0.02,
    missCost: 0.4,
    continuationProbability: 0.15,
  });
  await vi.advanceTimersByTimeAsync(DECIDE_AT_MS - 1);
  expect(session.compactions).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.compactions).toHaveLength(1);
});

it("still compacts after a late timer, but without claiming a warm cache", async () => {
  const session = harness();
  session.finishTurn();

  // A sleeping laptop fires the timer after expiry.
  vi.setSystemTime(TTL_MS);
  await vi.advanceTimersByTimeAsync(DECIDE_AT_MS);
  expect(session.compactions).toEqual([undefined]);
});

it("keeps the context when the user returns first", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(DECIDE_AT_MS - 1);
  session.state.idle = false;
  session.state.branch = [...session.state.branch, { type: "message", id: "leaf-2" }];
  session.emit({ type: "agent_start" });
  await vi.advanceTimersByTimeAsync(TTL_MS);
  expect(session.compactions).toHaveLength(0);
});

it("does not compact again after a successful compaction", async () => {
  const session = harness();
  session.finishTurn();
  await vi.advanceTimersByTimeAsync(DECIDE_AT_MS);

  session.emit({ type: "agent_settled", aborted: false });
  await vi.advanceTimersByTimeAsync(TTL_MS * 2);
  expect(session.compactions).toHaveLength(1);
});

it("leaves aborted runs, disabled settings, and small contexts alone", async () => {
  const aborted = harness();
  aborted.finishTurn(true);
  const disabled = harness({ enabled: false, minContextTokens: 50_000 });
  disabled.finishTurn();
  const small = harness({ enabled: true, minContextTokens: 200_000 });
  small.finishTurn();

  await vi.advanceTimersByTimeAsync(TTL_MS);
  expect([aborted, disabled, small].map((session) => session.compactions.length)).toEqual([
    0, 0, 0,
  ]);
});
