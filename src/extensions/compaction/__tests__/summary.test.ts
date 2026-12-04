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

function harness(replies: AssistantMessage[]) {
  let handler: ((event: ExtensionEvent, ctx: ExtensionContext) => unknown) | undefined;
  bindCompactionSummary({
    on(_name: string, candidate: unknown) {
      handler = candidate as typeof handler;
      return () => {};
    },
    getThinkingLevel: () => "high" as const,
  });
  const requests: { context: Context; options?: SimpleStreamOptions }[] = [];
  const ctx = {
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
  ) =>
    handler?.(
      {
        type: "session_before_compact",
        reason: "threshold",
        willRetry: false,
        customInstructions,
        signal: new AbortController().signal,
        branchEntries: [],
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

it("summarizes the compacted span with the summary template and adds no file lists", async () => {
  const session = harness([reply("## Goal\nFix the launcher.")]);

  const result = await session.compact({});

  expect(result).toEqual({
    compaction: {
      summary: "## Goal\nFix the launcher.",
      firstKeptEntryId: "kept-1",
      tokensBefore: 150_000,
      usage: usage(25),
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
      summary: "history\n\n---\n\n**Turn Context (split turn):**\n\nprefix",
      usage: { output: 13, totalTokens: 213, cost: { total: 0.6 } },
    },
  });
});

it("leaves the summary to pi when the model does not return one", async () => {
  const session = harness([reply("partial", "length")]);

  expect(await session.compact({})).toBeUndefined();
});
