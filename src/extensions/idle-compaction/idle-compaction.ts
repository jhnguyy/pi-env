import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMessage, ThinkingLevel } from "@earendil-works/pi-agent-core";
import {
  getCacheWarmingDelayMs,
  getPromptCacheTtlMs,
  isCacheWarmingReplayable,
  type SimpleStreamOptions,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactResult,
} from "@earendil-works/pi-coding-agent";
import { fileOverview } from "./files";

export interface IdleCompactionSettings {
  readonly enabled: boolean;
  readonly minContextTokens: number;
}

export interface IdleCompactionDeps {
  readonly settings: (cwd: string) => IdleCompactionSettings;
  readonly now: () => number;
}

// The warmer decides at getCacheWarmingDelayMs(ttl); look just after it so a refresh it sends is already visible.
const AFTER_WARM_DECISION_MS = 2_000;
// Matches the margin on both sides of expiry: too close to it, a cache read may already be a write.
const COLD_MARGIN_MS = 5_000;
const SUMMARY_MAX_TOKENS = 16_384;

// Bundles load from dist/; tests load the source beside the template.
const moduleDir = dirname(fileURLToPath(import.meta.url));
export const SUMMARY_REQUEST_PATH = join(
  basename(moduleDir) === "dist" ? dirname(moduleDir) : moduleDir,
  "summary-request.md",
);

interface IdleWatch {
  readonly ctx: ExtensionContext;
  readonly tipId: string;
  readonly ttlMs: number;
  readonly controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  summary?: { readonly text: string; readonly usage: Usage };
  compacting?: boolean;
}

// Pi's cache warmer appends usage entries, which move the leaf without changing the conversation.
function conversationTip(sessionManager: ExtensionContext["sessionManager"]): string | undefined {
  return [...sessionManager.getBranch()].reverse().find((entry) => entry.type !== "usage")?.id;
}

/**
 * Compacts an idle session once its prompt cache has expired, using a summary written while the cache was still
 * warm so the summary request reads the cached prefix instead of paying for it again.
 */
export function bindIdleCompaction(
  pi: Pick<ExtensionAPI, "on" | "getThinkingLevel">,
  deps: IdleCompactionDeps,
): void {
  // The last request is the cached prefix; the reply it produced follows it uncached.
  let lastRequest: AgentMessage[] | undefined;
  let lastReply: AgentMessage | undefined;
  let lastCacheTouchAt = 0;
  let compactedTipId: string | undefined;
  let watch: IdleWatch | undefined;

  const drop = (current = watch) => {
    if (!current || watch !== current) return;
    clearTimeout(current.timer);
    current.controller.abort();
    watch = undefined;
  };

  const stillIdle = (current: IdleWatch) =>
    watch === current &&
    current.ctx.isIdle() &&
    conversationTip(current.ctx.sessionManager) === current.tipId;

  const schedule = (current: IdleWatch, time: number, step: (current: IdleWatch) => unknown) => {
    current.timer = setTimeout(() => step(current), Math.max(0, time - deps.now()));
    current.timer.unref?.();
  };

  const apply = (current: IdleWatch) => {
    if (!stillIdle(current)) return drop(current);
    const coldAt = lastCacheTouchAt + current.ttlMs + COLD_MARGIN_MS;
    if (deps.now() < coldAt) return schedule(current, coldAt, apply);
    current.compacting = true;
    current.ctx.compact({
      onComplete: () => {
        compactedTipId = current.tipId;
      },
      onError: () => drop(current),
    });
  };

  const prepare = async (current: IdleWatch) => {
    if (!stillIdle(current)) return drop(current);
    const decideAt =
      lastCacheTouchAt + (getCacheWarmingDelayMs(current.ttlMs) ?? 0) + AFTER_WARM_DECISION_MS;
    // A cache refresh moved the expiry; wait for the warmer's next decision.
    if (deps.now() < decideAt) return schedule(current, decideAt, prepare);

    // After a late timer (sleep) the replay would rewrite the cache; pi summarizes at compaction instead.
    const sentAt = deps.now();
    const conversation = lastRequest && lastReply ? [...lastRequest, lastReply] : undefined;
    if (sentAt < lastCacheTouchAt + current.ttlMs - COLD_MARGIN_MS && conversation) {
      const summary = await requestSummary(current, conversation, pi.getThinkingLevel());
      if (!stillIdle(current)) return drop(current);
      if (summary) {
        current.summary = summary;
        // Reading the cached prefix refreshes the entry, so the cache stays warm for another lifetime.
        lastCacheTouchAt = sentAt;
      }
    }
    apply(current);
  };

  pi.on("context_with_system", (event) => {
    lastRequest = event.messages;
    lastReply = undefined;
    lastCacheTouchAt = deps.now();
  });
  pi.on("message_end", (event) => {
    if (event.message.role === "assistant") lastReply = event.message;
  });
  pi.on("cache_warming_decision", (event) => {
    if (event.action === "warm") lastCacheTouchAt = deps.now();
  });
  pi.on("agent_start", () => drop());
  pi.on("session_shutdown", () => {
    drop();
    lastRequest = undefined;
    lastReply = undefined;
  });

  pi.on("agent_settled", (event, ctx) => {
    drop();
    if (event.aborted) return;
    const tipId = conversationTip(ctx.sessionManager);
    const settings = deps.settings(ctx.cwd);
    const ttlMs = ctx.model ? getPromptCacheTtlMs(ctx.model, undefined) : undefined;
    if (!settings.enabled || !tipId || tipId === compactedTipId || ttlMs === undefined) return;
    if ((ctx.getContextUsage()?.tokens ?? 0) < settings.minContextTokens) return;
    watch = { ctx, tipId, ttlMs, controller: new AbortController() };
    schedule(watch, deps.now(), prepare);
  });

  // Only compactions this extension started use its summary; manual and threshold ones stay pi's.
  pi.on("session_before_compact", (event, ctx): SessionBeforeCompactResult | undefined => {
    const summary = watch?.compacting ? watch.summary : undefined;
    if (!summary || watch?.tipId !== conversationTip(ctx.sessionManager)) return undefined;
    watch = undefined;
    const files = fileOverview(event, ctx.cwd);
    return {
      compaction: {
        summary: summary.text + files.section,
        firstKeptEntryId: event.preparation.firstKeptEntryId,
        tokensBefore: event.preparation.tokensBefore,
        usage: summary.usage,
        details: files.details,
      },
    };
  });
}

/** Replays the cached conversation with the summary instruction appended; undefined leaves summarizing to pi. */
async function requestSummary(
  { ctx, controller }: IdleWatch,
  conversation: AgentMessage[],
  level: ThinkingLevel,
): Promise<IdleWatch["summary"]> {
  const { model } = ctx;
  const options: SimpleStreamOptions = {
    maxTokens: Math.min(model?.maxTokens ?? SUMMARY_MAX_TOKENS, SUMMARY_MAX_TOKENS),
    sessionId: ctx.sessionManager.getSessionId(),
    signal: controller.signal,
    ...(level === "off" ? {} : { reasoning: level }),
  };
  // An unreplayable request (budget-based Anthropic thinking) would rewrite the cache instead of reading it.
  if (!model || !isCacheWarmingReplayable(model, options)) return undefined;
  try {
    const instruction = readFileSync(SUMMARY_REQUEST_PATH, "utf8");
    const response = await ctx.modelRegistry
      .streamSimple(
        model,
        {
          messages: [
            ...convertToLlm(conversation),
            { role: "user", content: [{ type: "text", text: instruction }], timestamp: Date.now() },
          ],
        },
        options,
      )
      .result();
    const text = response.content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("\n")
      .trim();
    return response.stopReason === "stop" && text ? { text, usage: response.usage } : undefined;
  } catch {
    return undefined;
  }
}
