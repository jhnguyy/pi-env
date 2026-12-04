import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  AssistantMessage,
  Context,
  Model,
  SimpleStreamOptions,
  Usage,
} from "@earendil-works/pi-ai";
import type {
  ExtensionContext,
  ExtensionEvent,
  SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { bindCompactionSummary, PROMPTS_DIR } from "../summary";

const prompt = (name: string) => readFileSync(join(PROMPTS_DIR, `${name}.md`), "utf8").trim();

const model = {
  id: "claude-test",
  name: "Claude test",
  provider: "anthropic",
  api: "anthropic-messages",
  baseUrl: "https://example.invalid",
  reasoning: true,
  input: ["text"],
  cost: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
  contextWindow: 200_000,
  maxTokens: 64_000,
} satisfies Model<"anthropic-messages">;

const usage = (output: number): Usage => ({
  input: 100,
  output,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 100 + output,
  cost: { input: 0.1, output: 0.2, cacheRead: 0, cacheWrite: 0, total: 0.3 },
});

const reply = (
  text: string,
  stopReason: AssistantMessage["stopReason"] = "stop",
): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: usage(text.length),
  stopReason,
  timestamp: 0,
});

const message = (text: string): AgentMessage => ({
  role: "user",
  content: [{ type: "text", text }],
  timestamp: 0,
});

function harness(
  replies: AssistantMessage[],
  warm?: AgentMessage[],
  level: "off" | "high" = "high",
) {
  let handler: ((event: ExtensionEvent, ctx: ExtensionContext) => unknown) | undefined;
  bindCompactionSummary(
    {
      on(_name: string, candidate: unknown) {
        handler = candidate as typeof handler;
        return () => {};
      },
      getThinkingLevel: () => level,
    },
    () => warm,
  );
  const requests: { context: Context; options?: SimpleStreamOptions }[] = [];
  const ctx = {
    cwd: "/repo",
    model,
    sessionManager: { getSessionId: () => "session-1" },
    modelRegistry: {
      streamSimple: (
        _model: Model<"anthropic-messages">,
        context: Context,
        options?: SimpleStreamOptions,
      ) => {
        requests.push({ context, options });
        const next = replies.shift() ?? reply("unexpected");
        return { result: async () => next };
      },
    },
  } as ExtensionContext;
  const compact = (
    preparation: Partial<SessionBeforeCompactEvent["preparation"]>,
    customInstructions?: string,
    branchEntries: SessionBeforeCompactEvent["branchEntries"] = [],
  ) =>
    handler?.(
      {
        type: "session_before_compact",
        reason: "threshold",
        willRetry: false,
        customInstructions,
        signal: new AbortController().signal,
        branchEntries,
        preparation: {
          firstKeptEntryId: "kept-1",
          tokensBefore: 150_000,
          messagesToSummarize: [message("Fix the launcher.")],
          turnPrefixMessages: [],
          isSplitTurn: false,
          fileOps: { read: new Set(["docs/setup.md"]), written: new Set(), edited: new Set() },
          settings: { enabled: true, reserveTokens: 16_384, keepRecentTokens: 20_000 },
          ...preparation,
        },
      },
      ctx,
    );
  const userText = (index: number) => {
    const content = requests[index]?.context.messages[0]?.content;
    return Array.isArray(content) && content[0]?.type === "text" ? content[0].text : "";
  };
  return { compact, requests, userText };
}

it("summarizes the compacted span with the summary template and a folder file overview", async () => {
  const session = harness([reply("## Goal\nFix the launcher.")]);

  const result = await session.compact({});

  expect(result).toEqual({
    compaction: {
      summary: "## Goal\nFix the launcher.\n\n## Files\nRead:\n- docs/setup.md",
      firstKeptEntryId: "kept-1",
      tokensBefore: 150_000,
      usage: usage(25),
      details: { readFiles: ["docs/setup.md"], modifiedFiles: [] },
    },
  });
  expect(session.requests[0]?.context.systemPrompt).toBe(prompt("system"));
  expect(session.userText(0)).toMatch(
    /^<conversation>\n[\s\S]*Fix the launcher\.[\s\S]*\n<\/conversation>\n\n/,
  );
  expect(session.userText(0).endsWith(prompt("summary"))).toBe(true);
  expect(session.requests[0]?.options).toMatchObject({ cacheRetention: "none", reasoning: "high" });
});

it("updates the previous summary with the update template", async () => {
  const session = harness([reply("updated")]);

  await session.compact({ previousSummary: "## Goal\nEarlier." }, "Focus on tests");

  expect(session.userText(0)).toContain(
    "<previous-summary>\n## Goal\nEarlier.\n</previous-summary>\n\n",
  );
  expect(
    session.userText(0).endsWith(`${prompt("update")}\n\nAdditional focus: Focus on tests`),
  ).toBe(true);
});

it("summarizes a split turn's prefix separately and merges it as pi does", async () => {
  const session = harness([reply("history"), reply("prefix")]);

  const result = await session.compact({
    isSplitTurn: true,
    turnPrefixMessages: [message("Start the refactor.")],
  });

  expect(session.userText(1).endsWith(`# Instructions\n${prompt("turn-prefix")}`)).toBe(true);
  expect(result).toMatchObject({
    compaction: {
      summary: expect.stringMatching(
        /^history\n\n---\n\n\*\*Turn Context \(split turn\):\*\*\n\nprefix\n\n## Files/,
      ),
      usage: { output: 13, totalTokens: 213, cost: { total: 0.6 } },
    },
  });
});

it("leaves the summary to pi when the model does not return one", async () => {
  const session = harness([reply("partial", "length")]);

  expect(await session.compact({})).toBeUndefined();
});

it("replays the still-cached conversation for an idle compaction so the summary reads the cache", async () => {
  const cached = [message("Fix the launcher."), reply("Launcher fixed.")];
  const session = harness([reply("## Goal\nFix the launcher.")], cached, "off");

  const result = await session.compact({});

  expect(session.requests).toHaveLength(1);
  expect(session.requests[0]?.context.systemPrompt).toBeUndefined();
  expect(session.requests[0]?.context.messages.slice(0, -1)).toEqual(cached);
  expect(session.requests[0]?.context.messages.at(-1)).toMatchObject({
    role: "user",
    content: [{ type: "text", text: prompt("summary") }],
  });
  // The cache is only read when the request keeps the session's retention.
  expect(session.requests[0]?.options?.cacheRetention).toBeUndefined();
  expect(result).toMatchObject({
    compaction: { summary: "## Goal\nFix the launcher.\n\n## Files\nRead:\n- docs/setup.md" },
  });
});

it("falls back to the serialized summary when the cached replay fails", async () => {
  const session = harness(
    [reply("partial", "length"), reply("serialized")],
    [message("Fix it.")],
    "off",
  );

  const result = await session.compact({});

  expect(session.requests[1]?.context.systemPrompt).toBe(prompt("system"));
  expect(result).toMatchObject({ compaction: { summary: expect.stringMatching(/^serialized/) } });
});

it("summarizes without the cache when budget-based thinking would change its key", async () => {
  const session = harness([reply("serialized")], [message("Fix it.")], "high");

  await session.compact({});

  expect(session.requests).toHaveLength(1);
  expect(session.requests[0]?.context.systemPrompt).toBe(prompt("system"));
});

it("tells the replayed summary which trailing messages pi keeps verbatim", async () => {
  const entry = (id: string, text: string) => ({
    type: "message" as const,
    id,
    parentId: null,
    timestamp: "2026-12-03T00:00:00.000Z",
    message: message(text),
  });
  const session = harness([reply("summary")], [message("Fix it.")], "off");

  await session.compact({ firstKeptEntryId: "kept-1" }, undefined, [
    entry("old-1", "Earlier work."),
    entry("kept-1", "Recent request."),
    {
      type: "usage",
      id: "warm-1",
      parentId: "kept-1",
      timestamp: "2026-12-03T00:00:01.000Z",
      kind: "cache_warm",
      provider: "anthropic",
      model: "claude-test",
      usage: usage(1),
    },
    entry("kept-2", "Recent reply."),
  ]);

  expect(session.requests[0]?.context.messages.at(-1)?.content).toEqual([
    {
      type: "text",
      text: `${prompt("summary")}\n\nThe last 2 messages above stay in context verbatim after this summary. Summarize what comes before them and do not restate them.`,
    },
  ]);
});
