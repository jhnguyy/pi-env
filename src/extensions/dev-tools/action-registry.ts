/**
 * Action registry — centralizes handler, formatter, and renderer dispatch.
 *
 * Adding a new LSP action requires:
 * 1. Add the action to LspAction in protocol.ts
 * 2. Add a result type to protocol.ts
 * 3. Implement the handler in handlers.ts
 * 4. Register handler + formatter + renderer here
 *
 * No more switch statements in formatters.ts, renderers.ts, or daemon.ts dispatch.
 */

import type {
  DaemonRequest,
  DaemonResponse,
  LspAction,
  LspResult,
  PublicLspAction,
} from "./protocol";
import type { Effect } from "effect";
import type { LspBackendError } from "./backend";
import type { HandlerDeps, HandlerFailure } from "./handlers";
import type { ToolRenderResultOptions } from "@earendil-works/pi-coding-agent";
import type { ToolResultRenderContext } from "../../packages/pi/tool-rendering/tool-render";
import type { RenderTheme } from "./render-contracts";
import type { Text } from "@earendil-works/pi-tui";

// ─── Types ────────────────────────────────────────────────────────────────────

export type ActionHandler = (
  req: DaemonRequest,
  deps: HandlerDeps,
) => Effect.Effect<DaemonResponse, HandlerFailure | LspBackendError>;
export type ResultFormatter = (result: any) => string;
export type ResultRenderer = (
  result: any,
  opts: Pick<ToolRenderResultOptions, "expanded">,
  theme: RenderTheme,
  context: ToolResultRenderContext,
) => Text;

interface ActionEntry {
  handler: ActionHandler;
  formatter: ResultFormatter;
  renderer: ResultRenderer;
}

// ─── Registry ─────────────────────────────────────────────────────────────────

const registry = new Map<PublicLspAction, ActionEntry>();

export function registerAction(action: PublicLspAction, entry: ActionEntry): void {
  registry.set(action, entry);
}

/** Look up all three dispatch functions for an action in one call. */
export function getAction(action: LspAction): ActionEntry | undefined {
  if (action === "shutdown") return undefined;
  return registry.get(action);
}

/** Format any LspResult by dispatching to the registered formatter. */
export function formatResult(result: LspResult): string {
  const entry = registry.get(result.action);
  if (!entry) return JSON.stringify(result);
  return entry.formatter(result);
}
