import { Effect } from "effect";
import type { ToolingTelemetryRuntime } from "../../packages/telemetry/tooling.js";
import { noopToolingTelemetryRuntime } from "../../packages/telemetry/tooling.js";
import { getActionHandler } from "./action-handlers";
import type { FileCache } from "./file-cache";
import { handlerErrorMessage, type HandlerBackend, type HandlerDeps } from "./handlers";
import { errorResponse, okResponse, type DaemonRequest, type DaemonResponse } from "./protocol";
import { DevToolsOperation, DevToolsSpanName, withSafeDevToolsSpan } from "./telemetry";

export interface DaemonRequestDeps {
  readonly backends: readonly HandlerBackend[];
  readonly fileCache: FileCache;
  readonly getIdleMs: () => number;
  readonly telemetry?: ToolingTelemetryRuntime;
}

/** Executes parsed requests; the daemon retains transport and resource ownership. */
export function createDaemonRequestExecutor({
  backends,
  fileCache,
  getIdleMs,
  telemetry = noopToolingTelemetryRuntime,
}: DaemonRequestDeps): (req: DaemonRequest) => Promise<DaemonResponse> {
  const deps: HandlerDeps = {
    backends,
    fileCache,
    getIdleMs,
    getBackend: (path) => {
      const backend = backends.find((candidate) => candidate.handles(path));
      if (!backend) throw new Error(`No language server configured for: ${path}`);
      return backend;
    },
    getWorkspaceSymbolBackends: () =>
      backends.filter((backend) => backend.supportsWorkspaceSymbols),
  };

  function dispatch(req: DaemonRequest) {
    if (req.action === "shutdown") {
      return Effect.succeed(
        okResponse(req.id, {
          action: "status",
          state: "initializing",
          running: false,
          backend: { name: "unknown", running: false },
          project: { mode: "unknown" },
          initialization: { state: "initializing" },
          semantic: { available: false },
          projects: [],
          openFiles: [],
          watchedFiles: 0,
          idleMs: 0,
        }),
      );
    }
    const handler = getActionHandler(req.action);
    return handler
      ? handler(req, deps)
      : Effect.succeed(errorResponse(req.id, `Unknown action: ${req.action}`));
  }

  return async (req) => {
    try {
      return await Effect.runPromise(
        telemetry.provide(
          withSafeDevToolsSpan(
            telemetry.diagnostics,
            DevToolsSpanName.DaemonRequest,
            {
              operation: DevToolsOperation.DaemonRequest,
              action:
                req.action === "shutdown" || getActionHandler(req.action) ? req.action : "unknown",
            },
            Effect.suspend(() => dispatch(req)),
            () => "dispatch",
            (response) =>
              response.ok ? { outcome: "success" } : { outcome: "failure", error_kind: "response" },
          ).pipe(
            Effect.catch((error) =>
              Effect.succeed(errorResponse(req.id, handlerErrorMessage(error))),
            ),
          ),
        ),
      );
    } catch (error: unknown) {
      return errorResponse(req.id, handlerErrorMessage(error));
    }
  };
}
