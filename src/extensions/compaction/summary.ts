import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Usage } from "@earendil-works/pi-ai";
import {
  convertToLlm,
  serializeConversation,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
} from "@earendil-works/pi-coding-agent";

// Bundles load from dist/; tests load the source beside the prompts.
const moduleDir = dirname(fileURLToPath(import.meta.url));
export const PROMPTS_DIR = join(
  basename(moduleDir) === "dist" ? dirname(moduleDir) : moduleDir,
  "prompts",
);
const prompt = (name: "system" | "summary" | "update" | "turn-prefix") =>
  readFileSync(join(PROMPTS_DIR, `${name}.md`), "utf8").trim();

/**
 * Pi's compaction with the summary prompts replaced by the templates in prompts/. Pi still chooses the cut point,
 * kept messages, and previous summary, and persists the entry; this mirrors its summarization (iterative updates,
 * split turns, failure handling) but adds no file lists. Returning undefined lets pi's own summary run instead.
 */
export function bindCompactionSummary(pi: Pick<ExtensionAPI, "on" | "getThinkingLevel">): void {
  pi.on("session_before_compact", async (event, ctx) => {
    const { firstKeptEntryId, tokensBefore, isSplitTurn, turnPrefixMessages } = event.preparation;
    try {
      const history = await summarizeHistory(event, ctx, pi.getThinkingLevel());
      const prefix =
        isSplitTurn && turnPrefixMessages.length > 0
          ? await summarize(
              ctx,
              event,
              pi.getThinkingLevel(),
              withFocus(
                `# Conversation\n${conversation(turnPrefixMessages)}\n\n# Instructions\n${prompt("turn-prefix")}`,
                event.customInstructions,
              ),
            )
          : undefined;
      if (!prefix) return { compaction: { firstKeptEntryId, tokensBefore, ...history } };
      return {
        compaction: {
          firstKeptEntryId,
          tokensBefore,
          summary: `${history.summary}\n\n---\n\n**Turn Context (split turn):**\n\n${prefix.summary}`,
          usage: history.usage ? addUsage(history.usage, prefix.usage) : prefix.usage,
        },
      };
    } catch {
      return undefined;
    }
  });
}

async function summarizeHistory(
  event: SessionBeforeCompactEvent,
  ctx: ExtensionContext,
  level: ReturnType<ExtensionAPI["getThinkingLevel"]>,
): Promise<{ summary: string; usage?: Usage }> {
  const { messagesToSummarize, previousSummary, isSplitTurn } = event.preparation;
  // A split turn with nothing before it keeps the previous summary as its history, as pi does.
  if (isSplitTurn && messagesToSummarize.length === 0) {
    return { summary: previousSummary ?? "No prior history." };
  }
  const previous = previousSummary
    ? `<previous-summary>\n${previousSummary}\n</previous-summary>\n\n`
    : "";
  const text =
    `<conversation>\n${conversation(messagesToSummarize)}\n</conversation>\n\n${previous}` +
    withFocus(prompt(previousSummary ? "update" : "summary"), event.customInstructions);
  return summarize(ctx, event, level, text);
}

async function summarize(
  ctx: ExtensionContext,
  event: SessionBeforeCompactEvent,
  level: ReturnType<ExtensionAPI["getThinkingLevel"]>,
  text: string,
): Promise<{ summary: string; usage: Usage }> {
  const { model } = ctx;
  if (!model) throw new Error("No model selected for compaction");
  const response = await ctx.modelRegistry
    .streamSimple(
      model,
      {
        systemPrompt: prompt("system"),
        messages: [{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() }],
      },
      {
        signal: event.signal,
        sessionId: ctx.sessionManager.getSessionId(),
        // One-off summaries are not reused, so pi writes nothing to the cache for them.
        cacheRetention: "none",
        ...(model.reasoning && level !== "off" ? { reasoning: level } : {}),
      },
    )
    .result();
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

function conversation(messages: AgentMessage[]): string {
  return serializeConversation(convertToLlm(messages));
}

function withFocus(text: string, customInstructions: string | undefined): string {
  return customInstructions ? `${text}\n\nAdditional focus: ${customInstructions}` : text;
}

function addUsage(a: Usage, b: Usage): Usage {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
    totalTokens: a.totalTokens + b.totalTokens,
    cost: {
      input: a.cost.input + b.cost.input,
      output: a.cost.output + b.cost.output,
      cacheRead: a.cost.cacheRead + b.cost.cacheRead,
      cacheWrite: a.cost.cacheWrite + b.cost.cacheWrite,
      total: a.cost.total + b.cost.total,
    },
  };
}
