import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { getCacheWarmingDelayMs, getPromptCacheTtlMs } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface IdleCompactionSettings {
  readonly enabled: boolean;
  readonly minContextTokens: number;
}

export interface IdleCompactionDeps {
  readonly settings: (cwd: string) => IdleCompactionSettings;
  readonly now: () => number;
}

// Pi's warmer decides at getCacheWarmingDelayMs(ttl); look just after it so a refresh it sends is already visible.
const AFTER_WARM_DECISION_MS = 2_000;
// Closer than this to expiry, a cache read may already be a write.
const EXPIRY_MARGIN_MS = 5_000;

interface IdleWatch {
  readonly ctx: ExtensionContext;
  readonly tipId: string;
  readonly ttlMs: number;
  timer?: ReturnType<typeof setTimeout>;
}

// Pi's cache warmer appends usage entries, which move the leaf without changing the conversation.
function conversationTip(sessionManager: ExtensionContext["sessionManager"]): string | undefined {
  return [...sessionManager.getBranch()].reverse().find((entry) => entry.type !== "usage")?.id;
}

/**
 * Runs Pi's compaction on an idle, never-compacted session just before its prompt cache expires: at the point where
 * Pi's warmer decides whether to refresh, if it did not. The lifetime is the model's `promptCache` for the active retention.
 * `warmConversation` gives the summary step the cached conversation while that compaction runs.
 */
export function bindIdleCompaction(
  pi: Pick<ExtensionAPI, "on">,
  deps: IdleCompactionDeps,
): { warmConversation: () => AgentMessage[] | undefined } {
  // The last request is the cached prefix; the reply it produced follows it uncached.
  let lastRequest: AgentMessage[] | undefined;
  let lastReply: AgentMessage | undefined;
  let lastCacheTouchAt = 0;
  let watch: IdleWatch | undefined;
  let warmUntil: number | undefined;

  const drop = (current = watch) => {
    if (!current || watch !== current) return;
    clearTimeout(current.timer);
    watch = undefined;
  };

  const compactBeforeExpiry = (current: IdleWatch) => {
    const stillIdle =
      watch === current &&
      current.ctx.isIdle() &&
      conversationTip(current.ctx.sessionManager) === current.tipId;
    if (!stillIdle) return drop(current);
    const decideAt =
      lastCacheTouchAt + (getCacheWarmingDelayMs(current.ttlMs) ?? 0) + AFTER_WARM_DECISION_MS;
    if (deps.now() < decideAt) {
      // A refresh moved the expiry; wait for the warmer's next decision.
      current.timer = setTimeout(() => compactBeforeExpiry(current), decideAt - deps.now());
      current.timer.unref?.();
      return;
    }
    drop(current);
    // A late timer (after sleep) finds the cache expired, so compacting would save nothing.
    const expiresAt = lastCacheTouchAt + current.ttlMs - EXPIRY_MARGIN_MS;
    if (deps.now() >= expiresAt) return;
    warmUntil = expiresAt;
    const done = () => {
      warmUntil = undefined;
    };
    current.ctx.compact({ onComplete: done, onError: done });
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
    if (!settings.enabled || !tipId || ttlMs === undefined) return;
    // A compacted context is mostly its summary; compacting again would only re-summarize the summary.
    if (ctx.sessionManager.getBranch().some((entry) => entry.type === "compaction")) return;
    if ((ctx.getContextUsage()?.tokens ?? 0) < settings.minContextTokens) return;
    watch = { ctx, tipId, ttlMs };
    compactBeforeExpiry(watch);
  });

  return {
    warmConversation: () =>
      warmUntil !== undefined && deps.now() < warmUntil && lastRequest && lastReply
        ? [...lastRequest, lastReply]
        : undefined,
  };
}
