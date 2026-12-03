import { Effect } from "effect";
import type { LspBackendError } from "./backend";
import type { DaemonRequest, DaemonResponse, PublicLspAction } from "./protocol";
import type { HandlerDeps, HandlerFailure } from "./handlers";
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

type ActionHandler = (
  req: DaemonRequest,
  deps: HandlerDeps,
) => Effect.Effect<DaemonResponse, HandlerFailure | LspBackendError>;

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

const actionHandlers = {
  diagnostics: handleDiagnostics,
  hover: handleHover,
  definition: handleDefinition,
  implementation: handleImplementation,
  references: handleReferences,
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
