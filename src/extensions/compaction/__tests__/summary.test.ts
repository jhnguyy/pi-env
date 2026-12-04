import { readFileSync } from "node:fs";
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
import { bindCompactionSummary, TEMPLATE_PATH } from "../summary";

const template = readFileSync(TEMPLATE_PATH, "utf8").trim();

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
  blockImages = false,
) {
  let handler: ((event: ExtensionEvent, ctx: ExtensionContext) => unknown) | undefined;
  bindCompactionSummary(
    {
      on(_name: string, candidate: unknown) {
        handler = candidate as typeof handler;
        return () => {};
      },
      getThinkingLevel: () => level,
      getSettings: () => ({ images: { blockImages } }),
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

it("asks for every summary with the template, including the previous summary, a split turn, and focus", async () => {
  const session = harness([reply("## Goal\nFix the launcher.")]);

  const result = await session.compact(
    {
      previousSummary: "## Goal\nEarlier.",
      isSplitTurn: true,
      turnPrefixMessages: [message("Start the refactor.")],
    },
    "Focus on tests",
  );

  expect(session.requests).toHaveLength(1);
  expect(session.userText(0)).toMatch(
    /^<conversation>\n[\s\S]*Fix the launcher\.[\s\S]*Start the refactor\.[\s\S]*\n<\/conversation>\n\n<previous-summary>\n## Goal\nEarlier\.\n<\/previous-summary>\n\n/,
  );
  expect(session.userText(0).endsWith(`${template}\n\nAdditional focus: Focus on tests`)).toBe(
    true,
  );
  // One-off summaries write nothing to the cache, as pi's do.
  expect(session.requests[0]?.options).toMatchObject({ cacheRetention: "none", reasoning: "high" });
  expect(result).toEqual({
    compaction: {
      summary: "## Goal\nFix the launcher.\n\n## Files\nRead:\n- docs/setup.md",
      firstKeptEntryId: "kept-1",
      tokensBefore: 150_000,
      usage: usage(25),
      details: { readFiles: ["docs/setup.md"], modifiedFiles: [] },
    },
  });
});

it("replays the cached conversation for an idle compaction and names the messages pi keeps", async () => {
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
    // Cache-warming usage entries are not messages.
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

  expect(session.requests).toHaveLength(1);
  // The session's retention stays, so the provider can read the cached prefix.
  expect(session.requests[0]?.options?.cacheRetention).toBeUndefined();
  expect(session.requests[0]?.context.messages.at(-1)?.content).toEqual([
    {
      type: "text",
      text: `${template}\n\nThe last 2 messages above stay in context verbatim after this summary. Summarize what comes before them and do not restate them.`,
    },
  ]);
});

it("summarizes from text instead of replaying images that settings block", async () => {
  const withImage: AgentMessage = {
    role: "user",
    content: [
      { type: "text", text: "What does this show?" },
      { type: "image", data: "aW1hZ2U=", mimeType: "image/png" },
    ],
    timestamp: 0,
  };
  const session = harness([reply("summary")], [withImage], "off", true);

  await session.compact({ messagesToSummarize: [withImage] });

  expect(session.requests).toHaveLength(1);
  expect(session.userText(0)).toMatch(/^<conversation>/);
  expect(JSON.stringify(session.requests[0]?.context)).not.toContain("aW1hZ2U=");
});

it("leaves the compaction to pi when the model returns no complete summary", async () => {
  const session = harness([reply("partial", "length")]);

  expect(await session.compact({})).toBeUndefined();
});
