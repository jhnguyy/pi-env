import { getPromptCacheTtlMs } from "@earendil-works/pi-ai";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

export interface IdleCompactionSettings {
  readonly enabled: boolean;
  readonly minContextTokens: number;
}

export interface IdleCompactionDeps {
  readonly settings: (cwd: string) => IdleCompactionSettings;
  readonly now: () => number;
}

// Compact a little after expiry so a cache entry is not discarded while it may still be read.
const COLD_MARGIN_MS = 5_000;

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
 * Runs Pi's compaction once an idle session's prompt cache has expired, so the next request writes the compacted
 * context instead of the whole conversation. The cache lifetime is the model's `promptCache` for the active
 * retention; refreshes by Pi's cache warmer push the expiry back.
 */
export function bindIdleCompaction(pi: Pick<ExtensionAPI, "on">, deps: IdleCompactionDeps): void {
  let lastCacheTouchAt = 0;
  let compactedTipId: string | undefined;
  let watch: IdleWatch | undefined;

  const drop = (current = watch) => {
    if (!current || watch !== current) return;
    clearTimeout(current.timer);
    watch = undefined;
  };

  const compactWhenCold = (current: IdleWatch) => {
    const stillIdle =
      watch === current &&
      current.ctx.isIdle() &&
      conversationTip(current.ctx.sessionManager) === current.tipId;
    if (!stillIdle) return drop(current);
    const coldAt = lastCacheTouchAt + current.ttlMs + COLD_MARGIN_MS;
    if (deps.now() < coldAt) {
      current.timer = setTimeout(() => compactWhenCold(current), coldAt - deps.now());
      current.timer.unref?.();
      return;
    }
    drop(current);
    current.ctx.compact({
      onComplete: () => {
        compactedTipId = current.tipId;
      },
    });
  };

  pi.on("context_with_system", () => {
    lastCacheTouchAt = deps.now();
  });
  pi.on("cache_warming_decision", (event) => {
    if (event.action === "warm") lastCacheTouchAt = deps.now();
  });
  pi.on("agent_start", () => drop());
  pi.on("session_shutdown", () => drop());

  pi.on("agent_settled", (event, ctx) => {
    drop();
    if (event.aborted) return;
    const tipId = conversationTip(ctx.sessionManager);
    const settings = deps.settings(ctx.cwd);
    const ttlMs = ctx.model ? getPromptCacheTtlMs(ctx.model, undefined) : undefined;
    if (!settings.enabled || !tipId || tipId === compactedTipId || ttlMs === undefined) return;
    if ((ctx.getContextUsage()?.tokens ?? 0) < settings.minContextTokens) return;
    watch = { ctx, tipId, ttlMs };
    compactWhenCold(watch);
  });
}
