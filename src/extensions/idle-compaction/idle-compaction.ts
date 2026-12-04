import { readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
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
  readonly leafId: string;
  readonly ttlMs: number;
  readonly controller: AbortController;
  timer?: ReturnType<typeof setTimeout>;
  summary?: { readonly text: string; readonly usage: Usage };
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
  let compactedLeafId: string | undefined;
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
    current.ctx.sessionManager.getLeafId() === current.leafId;

  const schedule = (current: IdleWatch, time: number, step: (current: IdleWatch) => unknown) => {
    current.timer = setTimeout(() => step(current), Math.max(0, time - deps.now()));
    current.timer.unref?.();
  };

  const apply = (current: IdleWatch) => {
    if (!stillIdle(current)) return drop(current);
    const coldAt = lastCacheTouchAt + current.ttlMs + COLD_MARGIN_MS;
    if (deps.now() < coldAt) return schedule(current, coldAt, apply);
    compactedLeafId = current.leafId;
    current.ctx.compact({ onError: () => drop(current) });
  };

  const prepare = async (current: IdleWatch) => {
    if (!stillIdle(current)) return drop(current);
    const decideAt =
      lastCacheTouchAt + (getCacheWarmingDelayMs(current.ttlMs) ?? 0) + AFTER_WARM_DECISION_MS;
    // A cache refresh moved the expiry; wait for the warmer's next decision.
    if (deps.now() < decideAt) return schedule(current, decideAt, prepare);

    const { ctx, controller } = current;
    const level = pi.getThinkingLevel();
    const options: SimpleStreamOptions = {
      maxTokens: Math.min(ctx.model?.maxTokens ?? SUMMARY_MAX_TOKENS, SUMMARY_MAX_TOKENS),
      sessionId: ctx.sessionManager.getSessionId(),
      signal: controller.signal,
      ...(level === "off" ? {} : { reasoning: level }),
    };
    // Without a replayable request the summary would rewrite the cache; pi summarizes at compaction instead.
    if (ctx.model && lastRequest && lastReply && isCacheWarmingReplayable(ctx.model, options)) {
      const sentAt = deps.now();
      try {
        const instruction = readFileSync(SUMMARY_REQUEST_PATH, "utf8");
        const response = await ctx.modelRegistry
          .streamSimple(
            ctx.model,
            {
              messages: [
                ...convertToLlm([...lastRequest, lastReply]),
                { role: "user", content: [{ type: "text", text: instruction }], timestamp: sentAt },
              ],
            },
            options,
          )
          .result();
        const text = response.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("\n")
          .trim();
        if (response.stopReason === "stop" && text) {
          current.summary = { text, usage: response.usage };
          // Reading the cached prefix refreshes the entry, so the cache stays warm for another lifetime.
          lastCacheTouchAt = sentAt;
        }
      } catch {
        // Leave the summary unset; pi's own summarization runs at compaction.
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

  pi.on("agent_settled", (_event, ctx) => {
    drop();
    const leafId = ctx.sessionManager.getLeafId();
    const settings = deps.settings(ctx.cwd);
    const ttlMs = ctx.model ? getPromptCacheTtlMs(ctx.model, undefined) : undefined;
    if (!settings.enabled || !leafId || leafId === compactedLeafId || ttlMs === undefined) return;
    if ((ctx.getContextUsage()?.tokens ?? 0) < settings.minContextTokens) return;
    watch = { ctx, leafId, ttlMs, controller: new AbortController() };
    schedule(watch, deps.now(), prepare);
  });

  pi.on("session_before_compact", (event, ctx): SessionBeforeCompactResult | undefined => {
    const summary = watch?.summary;
    if (!summary || watch?.leafId !== ctx.sessionManager.getLeafId()) return undefined;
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
