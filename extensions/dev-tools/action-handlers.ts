import { Effect } from "effect";
import type { ActionHandler } from "./action-registry";
import type { DaemonRequest, DaemonResponse, PublicLspAction } from "./protocol";
import type { HandlerDeps } from "./handlers";
import { runWithDevToolsParentSpan } from "./telemetry";
import {
  handleDiagnostics,
  handleHover,
  handleDefinition,
  handleImplementation,
  handleReferences,
  handleRename,
  handleIncomingCalls,
  handleOutgoingCalls,
  handleSymbols,
  handleStatus,
  handlerFailure,
} from "./handlers";

function fromLegacyHandler(
  handler: (req: DaemonRequest, deps: HandlerDeps) => Promise<DaemonResponse> | DaemonResponse,
): ActionHandler {
  return (req, deps) => {
    const invoke = async () => handler(req, deps);
    const run = () => Effect.tryPromise({ try: invoke, catch: handlerFailure });
    return Effect.currentSpan.pipe(
      Effect.matchEffect({
        onFailure: run,
        onSuccess: (parent) =>
          Effect.tryPromise({
            try: () => runWithDevToolsParentSpan(parent, invoke),
            catch: handlerFailure,
          }),
      }),
    );
  };
}

/** Routing authority shared by daemon execution and the presentation registry. */
export const actionHandlers = {
  diagnostics: fromLegacyHandler(handleDiagnostics),
  hover: fromLegacyHandler(handleHover),
  definition: handleDefinition,
  implementation: handleImplementation,
  references: fromLegacyHandler(handleReferences),
  rename: fromLegacyHandler(handleRename),
  "incoming-calls": fromLegacyHandler(handleIncomingCalls),
  "outgoing-calls": fromLegacyHandler(handleOutgoingCalls),
  symbols: fromLegacyHandler(handleSymbols),
  status: fromLegacyHandler(handleStatus),
} satisfies Record<PublicLspAction, ActionHandler>;

export function getActionHandler(action: string): ActionHandler | undefined {
  return Object.hasOwn(actionHandlers, action)
    ? actionHandlers[action as PublicLspAction]
    : undefined;
}
