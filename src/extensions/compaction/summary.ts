import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  isCacheWarmingReplayable,
  type Context,
  type SimpleStreamOptions,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  serializeConversation,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";
import { fileOverview } from "./files";

// Bundles load from dist/; tests load the source beside the template.
const moduleDir = dirname(fileURLToPath(import.meta.url));
export const TEMPLATE_PATH = join(
  basename(moduleDir) === "dist" ? dirname(moduleDir) : moduleDir,
  "summary.md",
);

type Level = ReturnType<ExtensionAPI["getThinkingLevel"]>;
interface Summary {
  readonly summary: string;
  readonly usage: Usage;
}

/**
 * Pi's compaction with the summary prompt replaced by summary.md and pi's flat file lists replaced by a folder
 * overview. Pi still chooses the cut point, kept messages, and previous summary, and persists the entry.
 * When `warmConversation` supplies the still-cached conversation, the summary request replays it so its input is a
 * cache read; otherwise this mirrors pi's summarization. Returning undefined lets pi's own compaction run.
 */
export function bindCompactionSummary(
  pi: Pick<ExtensionAPI, "on" | "getThinkingLevel" | "getSettings">,
  warmConversation: () => AgentMessage[] | undefined = () => undefined,
): void {
  pi.on("session_before_compact", async (event, ctx) => {
    const level = pi.getThinkingLevel();
    // Pi swaps images for placeholders only on its own requests, so a replay would send blocked images.
    const warm = warmConversation();
    const blocked =
      pi.getSettings().images?.blockImages &&
      warm?.some(
        (message) =>
          (message.role === "user" || message.role === "toolResult") &&
          Array.isArray(message.content) &&
          message.content.some((block) => block.type === "image"),
      );
    try {
      const { summary, usage } =
        (await summarizeFromCache(event, ctx, level, blocked ? undefined : warm)) ??
        (await summarizeLikePi(event, ctx, level));
      const files = fileOverview(event, ctx.cwd);
      return {
        compaction: {
          summary: summary + files.section,
          firstKeptEntryId: event.preparation.firstKeptEntryId,
          tokensBefore: event.preparation.tokensBefore,
          usage,
          details: files.details,
        },
      };
    } catch {
      return undefined;
    }
  });
}

/** Replays the cached conversation with the summary template appended; undefined falls back to pi's flow. */
async function summarizeFromCache(
  event: SessionBeforeCompactEvent,
  ctx: ExtensionContext,
  level: Level,
  conversation: AgentMessage[] | undefined,
): Promise<Summary | undefined> {
  const { model } = ctx;
  if (!model || !conversation) return undefined;
  const options = requestOptions(event, ctx, level);
  // A request the cache cannot replay (budget-based Anthropic thinking) would rewrite it instead of reading it.
  if (!isCacheWarmingReplayable(model, options)) return undefined;
  // The replay must include the messages pi keeps verbatim for the cache to match, so say which they are.
  const { branchEntries, preparation } = event;
  const start = branchEntries.findIndex((entry) => entry.id === preparation.firstKeptEntryId);
  const kept =
    start < 0
      ? 0
      : branchEntries
          .slice(start)
          .filter((entry) => entry.type === "message" || entry.type === "custom_message").length;
  const text =
    readFileSync(TEMPLATE_PATH, "utf8").trim() +
    (kept > 0
      ? `\n\n${kept === 1 ? "The last message above stays" : `The last ${kept} messages above stay`} in context verbatim after this summary. Summarize what comes before ${kept === 1 ? "it and do not restate it" : "them and do not restate them"}.`
      : "");
  try {
    return await request(
      ctx,
      {
        messages: [
          ...convertToLlm(conversation),
          { role: "user", content: [{ type: "text", text }], timestamp: Date.now() },
        ],
      },
      options,
    );
  } catch {
    return undefined;
  }
}

/** Pi's summarization request (serialized conversation, no cache writes) with the template as its prompt. */
async function summarizeLikePi(
  event: SessionBeforeCompactEvent,
  ctx: ExtensionContext,
  level: Level,
): Promise<Summary> {
  const { messagesToSummarize, turnPrefixMessages, previousSummary } = event.preparation;
  // A split turn's prefix is summarized with the history in one request, as pi's custom-compaction example does.
  const conversation = serializeConversation(
    convertToLlm([...messagesToSummarize, ...turnPrefixMessages]),
  );
  const previous = previousSummary
    ? `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`
    : "";
  const focus = event.customInstructions ? `\n\nAdditional focus: ${event.customInstructions}` : "";
  const text = `<conversation>\n${conversation}\n</conversation>\n\n${previous}${readFileSync(TEMPLATE_PATH, "utf8").trim()}${focus}`;
  return request(
    ctx,
    { messages: [{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() }] },
    // One-off summaries are not reused, so pi writes nothing to the cache for them.
    { ...requestOptions(event, ctx, level), cacheRetention: "none" },
  );
}

function requestOptions(
  event: SessionBeforeCompactEvent,
  ctx: ExtensionContext,
  level: Level,
): SimpleStreamOptions {
  return {
    signal: event.signal,
    sessionId: ctx.sessionManager.getSessionId(),
    ...(ctx.model?.reasoning && level !== "off" ? { reasoning: level } : {}),
  };
}

async function request(
  ctx: ExtensionContext,
  context: Context,
  options: SimpleStreamOptions,
): Promise<Summary> {
  if (!ctx.model) throw new Error("No model selected for compaction");
  const response = await ctx.modelRegistry.streamSimple(ctx.model, context, options).result();
  if (
    response.stopReason !== "stop" ||
    response.content.some((block) => block.type === "toolCall")
  ) {
    throw new Error(`Compaction summary ended with ${response.stopReason}`);
  }
  const summary = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n");
  return { summary, usage: response.usage };
}
