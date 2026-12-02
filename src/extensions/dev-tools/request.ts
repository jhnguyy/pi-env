import { isAbsolute } from "node:path";
import * as Data from "effect/Data";
import * as Result from "effect/Result";
import type { DaemonRequest } from "./protocol";
import {
  DevToolsAction,
  DevToolsPathMode,
  getActionContract,
  type DevToolsActionContract,
} from "./action-contract";
export { DevToolsAction, DEV_TOOLS_ACTIONS } from "./action-contract";

export interface DevToolsParams {
  action: DevToolsAction;
  path?: string | string[];
  line?: number;
  character?: number;
  query?: string;
  newName?: string;
}

type ClientRequest = Omit<DaemonRequest, "id">;

export type RequestBuildError = Data.TaggedEnum<{
  RequestBuildError: { readonly message: string };
}>;

export const RequestBuildError = Data.taggedEnum<RequestBuildError>().RequestBuildError;

function requestBuildError(message: string): RequestBuildError {
  return RequestBuildError({ message });
}

function isPositiveInteger(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value > 0;
}

function normalizePathsForAction(
  params: DevToolsParams,
  contract: DevToolsActionContract,
): Result.Result<string[], RequestBuildError> {
  const rawPath = params.path;
  const paths = rawPath === undefined ? [] : Array.isArray(rawPath) ? rawPath : [rawPath];

  if (contract.pathMode === DevToolsPathMode.Single && paths.length > 1) {
    return Result.fail(
      requestBuildError(`${params.action} requires one path. ${paths.length} paths were provided.`),
    );
  }
  if (contract.requiresPath && paths.length === 0) {
    return Result.fail(requestBuildError(`${params.action} requires a path.`));
  }
  if (paths.some((path) => !isAbsolute(path))) {
    return Result.fail(requestBuildError(`${params.action} requires absolute paths.`));
  }
  if (contract.requiresPathOrQuery && paths.length === 0 && !params.query?.trim()) {
    return Result.fail(requestBuildError(`${params.action} requires a path or query.`));
  }
  return Result.succeed(contract.pathMode === DevToolsPathMode.None ? [] : paths);
}

function validateActionArguments(
  params: DevToolsParams,
  contract: DevToolsActionContract,
): Result.Result<void, RequestBuildError> {
  if (contract.needsPosition && (params.line === undefined || params.character === undefined)) {
    return Result.fail(requestBuildError(`${params.action} requires line and character values.`));
  }
  if (
    contract.needsPosition &&
    (!isPositiveInteger(params.line) || !isPositiveInteger(params.character))
  ) {
    return Result.fail(
      requestBuildError(`${params.action} requires positive integer line and character values.`),
    );
  }
  if (contract.requiresNewName && !params.newName?.trim()) {
    return Result.fail(requestBuildError(`${params.action} requires a non-empty newName.`));
  }

  return Result.succeed(undefined);
}

/** Build a daemon request from tool parameters. This pure function has no closure dependencies. */
export function buildClientRequestResult(
  params: DevToolsParams,
): Result.Result<ClientRequest, RequestBuildError> {
  const contract = getActionContract(params.action);
  const pathsResult = normalizePathsForAction(params, contract);
  if (Result.isFailure(pathsResult)) return Result.fail(pathsResult.failure);
  const argumentsResult = validateActionArguments(params, contract);
  if (Result.isFailure(argumentsResult)) return Result.fail(argumentsResult.failure);

  const paths = pathsResult.success;
  switch (params.action) {
    case DevToolsAction.Diagnostics:
      return Result.succeed({ action: params.action, paths });
    case DevToolsAction.Status:
      return Result.succeed({ action: params.action });
    case DevToolsAction.Symbols:
      return Result.succeed({ action: params.action, path: paths[0], query: params.query });
    case DevToolsAction.Hover:
    case DevToolsAction.Definition:
    case DevToolsAction.Implementation:
    case DevToolsAction.References:
    case DevToolsAction.IncomingCalls:
    case DevToolsAction.OutgoingCalls:
      return Result.succeed({
        action: params.action,
        path: paths[0],
        line: params.line,
        character: params.character,
      });
    case DevToolsAction.Rename:
      return Result.succeed({
        action: params.action,
        path: paths[0],
        line: params.line,
        character: params.character,
        newName: params.newName,
      });
  }
}

export function buildClientRequest<P extends DevToolsParams>(
  params: P,
): ClientRequest & { action: P["action"] };
export function buildClientRequest(params: DevToolsParams): ClientRequest {
  const result = buildClientRequestResult(params);
  if (Result.isFailure(result)) throw new Error(result.failure.message);
  return result.success;
}
