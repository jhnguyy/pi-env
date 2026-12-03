import type { AgentMessage } from "@earendil-works/pi-agent-core";
import {
  getCacheWarmingDelayMs,
  getPromptCacheTtlMs,
  isCacheWarmingReplayable,
  type Api,
  type AssistantMessage,
  type Model,
  type SimpleStreamOptions,
  type Usage,
} from "@earendil-works/pi-ai";
import {
  convertToLlm,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionBeforeCompactEvent,
  type SessionBeforeCompactResult,
} from "@earendil-works/pi-coding-agent";

export interface IdleCompactionSettings {
  readonly enabled: boolean;
  readonly minContextTokens: number;
}

export interface IdleCompactionDeps {
  readonly settings: (cwd: string) => IdleCompactionSettings;
  readonly now: () => number;
}

type IdleCompactionApi = Pick<ExtensionAPI, "on" | "getThinkingLevel">;

// The warmer decides at getCacheWarmingDelayMs(ttl); look just after it so a refresh it sends is already visible.
const AFTER_WARM_DECISION_MS = 2_000;
const COLD_MARGIN_MS = 5_000;
const SUMMARY_MAX_TOKENS = 16_384;

export const SUMMARY_REQUEST = `Write a context checkpoint so this session can continue after its earlier history is compacted. Do not continue the work, call tools, or answer open questions. Use this format and omit empty sections:

## Goal
The user's original request and the current goal, in the user's words where possible.

## Constraints & Preferences
Constraints, permissions, and preferences the user stated, with their scope.

## Progress
### In Progress
### Blocked
### Done
Outcomes only, each with its commit, pull request, note, or file.

## Key Decisions
Each decision, its rationale, and who made it (user, or agent proposal not yet confirmed).

## Next Steps

## Critical Context
Paths, branches, worktrees, commit SHAs, commands, and errors needed to continue. Point to where full results live instead of copying them.

Keep exact file paths, names, and error messages.`;

interface PreparedSummary {
  readonly leafId: string;
  readonly text: string;
  readonly usage: Usage;
}

interface IdleWatch {
  readonly ctx: ExtensionContext;
  readonly leafId: string;
  readonly ttlMs: number;
  timer?: ReturnType<typeof setTimeout>;
  summary?: PreparedSummary;
  controller: AbortController;
}

/**
 * Compacts an idle session once its prompt cache has expired, using a summary written while the cache was still
 * warm so the summary request reads the cached prefix instead of paying for it again.
 */
export function bindIdleCompaction(pi: IdleCompactionApi, deps: IdleCompactionDeps): void {
  // The last request is the cached prefix; the reply it produced follows it uncached.
  let lastRequest: AgentMessage[] | undefined;
  let lastReply: AgentMessage | undefined;
  let lastCacheTouchAt = 0;
  let compactedLeafId: string | undefined;
  let watch: IdleWatch | undefined;

  const drop = (current: IdleWatch | undefined) => {
    if (!current || watch !== current) return;
    if (current.timer) clearTimeout(current.timer);
    current.controller.abort();
    watch = undefined;
  };
  const cancel = () => drop(watch);

  const stillIdle = (current: IdleWatch) =>
    watch === current &&
    current.ctx.isIdle() &&
    current.ctx.sessionManager.getLeafId() === current.leafId;

  const at = (current: IdleWatch, time: number, step: (current: IdleWatch) => void) => {
    current.timer = setTimeout(() => step(current), Math.max(0, time - deps.now()));
    current.timer.unref?.();
  };

  const prepare = async (current: IdleWatch) => {
    if (!stillIdle(current)) return drop(current);
    const decisionAt = lastCacheTouchAt + (getCacheWarmingDelayMs(current.ttlMs) ?? 0);
    if (deps.now() < decisionAt + AFTER_WARM_DECISION_MS) {
      // A cache refresh moved the expiry; wait for the warmer's next decision.
      return at(current, decisionAt + AFTER_WARM_DECISION_MS, (next) => void prepare(next));
    }
    const conversation = lastRequest && lastReply ? [...lastRequest, lastReply] : undefined;
    const sentAt = deps.now();
    current.summary = await summarize(pi, current, conversation);
    if (!stillIdle(current)) return drop(current);
    // Reading the cached prefix refreshes the entry, so the cache stays warm for another lifetime.
    if (current.summary) lastCacheTouchAt = sentAt;
    at(current, lastCacheTouchAt + current.ttlMs + COLD_MARGIN_MS, apply);
  };

  const apply = (current: IdleWatch) => {
    if (!stillIdle(current)) return drop(current);
    if (deps.now() < lastCacheTouchAt + current.ttlMs + COLD_MARGIN_MS) {
      return at(current, lastCacheTouchAt + current.ttlMs + COLD_MARGIN_MS, apply);
    }
    compactedLeafId = current.leafId;
    current.ctx.compact({ onError: () => drop(current) });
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
  pi.on("agent_start", cancel);
  pi.on("session_shutdown", () => {
    cancel();
    lastRequest = undefined;
    lastReply = undefined;
  });

  pi.on("agent_settled", (_event, ctx) => {
    cancel();
    const leafId = ctx.sessionManager.getLeafId();
    const settings = deps.settings(ctx.cwd);
    const tokens = ctx.getContextUsage()?.tokens ?? 0;
    const ttlMs = ctx.model ? getPromptCacheTtlMs(ctx.model, undefined) : undefined;
    if (!settings.enabled || !leafId || leafId === compactedLeafId) return;
    if (ttlMs === undefined || tokens < settings.minContextTokens) return;
    watch = { ctx, leafId, ttlMs, controller: new AbortController() };
    at(watch, deps.now(), (current) => void prepare(current));
  });

  pi.on("session_before_compact", (event, ctx): SessionBeforeCompactResult | undefined => {
    const summary = watch?.summary;
    if (!summary || summary.leafId !== ctx.sessionManager.getLeafId()) return undefined;
    watch = undefined;
    return compactionResult(event, summary);
  });
}

async function summarize(
  pi: IdleCompactionApi,
  current: IdleWatch,
  conversation: AgentMessage[] | undefined,
): Promise<PreparedSummary | undefined> {
  const model = current.ctx.model;
  if (!model || !conversation) return undefined;
  const options = summaryOptions(pi, current);
  // Without a replayable request the summary would rewrite the cache; leave summarization to pi at apply time.
  if (!isCacheWarmingReplayable(model, options)) return undefined;
  try {
    const response = await current.ctx.modelRegistry
      .streamSimple(model, { messages: [...convertToLlm(conversation), summaryRequest()] }, options)
      .result();
    const text = summaryText(response);
    return text ? { leafId: current.leafId, text, usage: response.usage } : undefined;
  } catch {
    return undefined;
  }
}

function summaryOptions(pi: IdleCompactionApi, current: IdleWatch): SimpleStreamOptions {
  const level = pi.getThinkingLevel();
  return {
    maxTokens: maxSummaryTokens(current.ctx.model),
    sessionId: current.ctx.sessionManager.getSessionId(),
    signal: current.controller.signal,
    ...(level === "off" ? {} : { reasoning: level }),
  };
}

function maxSummaryTokens(model: Model<Api> | undefined): number {
  return Math.min(model?.maxTokens ?? SUMMARY_MAX_TOKENS, SUMMARY_MAX_TOKENS);
}

function summaryRequest() {
  return {
    role: "user" as const,
    content: [{ type: "text" as const, text: SUMMARY_REQUEST }],
    timestamp: Date.now(),
  };
}

function summaryText(response: AssistantMessage): string | undefined {
  if (response.stopReason !== "stop") return undefined;
  const text = response.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("\n")
    .trim();
  return text || undefined;
}

function compactionResult(
  event: SessionBeforeCompactEvent,
  summary: PreparedSummary,
): SessionBeforeCompactResult {
  const { fileOps, firstKeptEntryId, tokensBefore } = event.preparation;
  const modifiedFiles = [...new Set([...fileOps.edited, ...fileOps.written])].sort();
  const readFiles = [...fileOps.read].filter((path) => !modifiedFiles.includes(path)).sort();
  return {
    compaction: {
      summary:
        summary.text +
        fileSection("read-files", readFiles) +
        fileSection("modified-files", modifiedFiles),
      firstKeptEntryId,
      tokensBefore,
      usage: summary.usage,
      details: { readFiles, modifiedFiles },
    },
  };
}

function fileSection(tag: string, paths: readonly string[]): string {
  return paths.length ? `\n\n<${tag}>\n${paths.join("\n")}\n</${tag}>` : "";
}
