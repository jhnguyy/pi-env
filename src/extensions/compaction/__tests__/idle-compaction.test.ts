import type { Model } from "@earendil-works/pi-ai";
import type {
  CompactOptions,
  ExtensionContext,
  ExtensionEvent,
} from "@earendil-works/pi-coding-agent";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bindIdleCompaction } from "../idle-compaction";

const TTL_MS = 300_000;
const COLD_AT_MS = TTL_MS + 5_000;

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

type Handler = (event: ExtensionEvent, ctx: ExtensionContext) => unknown;

function harness(settings = { enabled: true, minContextTokens: 50_000 }) {
  const handlers = new Map<string, Handler[]>();
  bindIdleCompaction(
    {
      on(name: string, handler: unknown) {
        handlers.set(name, [...(handlers.get(name) ?? []), handler as Handler]);
        return () => {};
      },
    },
    { settings: () => settings, now: Date.now },
  );

  const state = { idle: true, branch: [{ type: "message", id: "leaf-1" }] };
  const compactions: CompactOptions[] = [];
  const ctx = {
    cwd: "/repo",
    model,
    isIdle: () => state.idle,
    getContextUsage: () => ({ tokens: 120_000, contextWindow: 200_000, percent: 60 }),
    sessionManager: { getBranch: () => state.branch },
    compact: (options: CompactOptions) => {
      compactions.push(options);
      options.onComplete?.({ summary: "", firstKeptEntryId: "kept-1", tokensBefore: 120_000 });
    },
  } as ExtensionContext;
  const emit = (event: ExtensionEvent) =>
    (handlers.get(event.type) ?? []).map((handler) => handler(event, ctx));

  const finishTurn = (aborted = false) => {
    state.idle = false;
    emit({ type: "agent_start" });
    emit({ type: "context_with_system", messages: [] });
    state.idle = true;
    emit({ type: "agent_settled", aborted });
  };
  return { state, compactions, emit, finishTurn };
}

beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
  vi.stubEnv("PI_CACHE_RETENTION", "short");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("runs pi's compaction once the model's cache lifetime has passed", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(COLD_AT_MS - 1);
  expect(session.compactions).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.compactions).toHaveLength(1);
});

it("uses the long lifetime under long retention", async () => {
  vi.stubEnv("PI_CACHE_RETENTION", "long");
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(COLD_AT_MS);
  expect(session.compactions).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(session.compactions).toHaveLength(1);
});

it("waits for the refreshed expiry when pi warms the cache", async () => {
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
  await vi.advanceTimersByTimeAsync(COLD_AT_MS - 1);
  expect(session.compactions).toHaveLength(0);
  await vi.advanceTimersByTimeAsync(1);
  expect(session.compactions).toHaveLength(1);
});

it("keeps the context when the user returns before expiry", async () => {
  const session = harness();
  session.finishTurn();

  await vi.advanceTimersByTimeAsync(TTL_MS - 1);
  session.state.idle = false;
  session.state.branch = [...session.state.branch, { type: "message", id: "leaf-2" }];
  session.emit({ type: "agent_start" });
  await vi.advanceTimersByTimeAsync(COLD_AT_MS);
  expect(session.compactions).toHaveLength(0);
});

it("compacts an idle period only once", async () => {
  const session = harness();
  session.finishTurn();
  await vi.advanceTimersByTimeAsync(COLD_AT_MS);

  session.emit({ type: "agent_settled", aborted: false });
  await vi.advanceTimersByTimeAsync(COLD_AT_MS);
  expect(session.compactions).toHaveLength(1);
});

it("leaves aborted runs, disabled settings, and small contexts alone", async () => {
  const aborted = harness();
  aborted.finishTurn(true);
  const disabled = harness({ enabled: false, minContextTokens: 50_000 });
  disabled.finishTurn();
  const small = harness({ enabled: true, minContextTokens: 200_000 });
  small.finishTurn();

  await vi.advanceTimersByTimeAsync(COLD_AT_MS);
  expect([aborted, disabled, small].map((session) => session.compactions.length)).toEqual([
    0, 0, 0,
  ]);
});
