import { isAbsolute } from "node:path";
import type { DaemonRequest } from "./protocol";
import {
  DevToolsAction,
  DevToolsPathMode,
  getActionContract,
  type DevToolsActionContract,
} from "./action-contract";

export interface DevToolsParams {
  action: DevToolsAction;
  path?: string | string[];
  line?: number;
  character?: number;
  query?: string;
  newName?: string;
}

type ClientRequest = Omit<DaemonRequest, "id">;

function isPositiveInteger(value: number | undefined): boolean {
  return value !== undefined && Number.isInteger(value) && value > 0;
}

function normalizePathsForAction(
  params: DevToolsParams,
  contract: DevToolsActionContract,
): string[] {
  const rawPath = params.path;
  const paths = rawPath === undefined ? [] : Array.isArray(rawPath) ? rawPath : [rawPath];

  if (contract.pathMode === DevToolsPathMode.Single && paths.length > 1) {
    throw new Error(`${params.action} requires one path. ${paths.length} paths were provided.`);
  }
  if (contract.requiresPath && paths.length === 0) {
    throw new Error(`${params.action} requires a path.`);
  }
  if (paths.some((path) => !isAbsolute(path))) {
    throw new Error(`${params.action} requires absolute paths.`);
  }
  if (contract.requiresPathOrQuery && paths.length === 0 && !params.query?.trim()) {
    throw new Error(`${params.action} requires a path or query.`);
  }
  return paths;
}

function validateActionArguments(params: DevToolsParams, contract: DevToolsActionContract): void {
  if (contract.needsPosition && (params.line === undefined || params.character === undefined)) {
    throw new Error(`${params.action} requires line and character values.`);
  }
  if (
    contract.needsPosition &&
    (!isPositiveInteger(params.line) || !isPositiveInteger(params.character))
  ) {
    throw new Error(`${params.action} requires positive integer line and character values.`);
  }
  if (contract.requiresNewName && !params.newName?.trim()) {
    throw new Error(`${params.action} requires a non-empty newName.`);
  }
}

export function buildClientRequest<P extends DevToolsParams>(
  params: P,
): ClientRequest & { action: P["action"] };
export function buildClientRequest(params: DevToolsParams): ClientRequest {
  const contract = getActionContract(params.action);
  const paths = normalizePathsForAction(params, contract);
  validateActionArguments(params, contract);
  switch (params.action) {
    case DevToolsAction.Diagnostics:
      return { action: params.action, paths };
    case DevToolsAction.Status:
      return { action: params.action };
    case DevToolsAction.Symbols:
      return { action: params.action, path: paths[0], query: params.query };
    case DevToolsAction.Hover:
    case DevToolsAction.Definition:
    case DevToolsAction.Implementation:
    case DevToolsAction.References:
    case DevToolsAction.IncomingCalls:
    case DevToolsAction.OutgoingCalls:
      return {
        action: params.action,
        path: paths[0],
        line: params.line,
        character: params.character,
      };
    case DevToolsAction.Rename:
      return {
        action: params.action,
        path: paths[0],
        line: params.line,
        character: params.character,
        newName: params.newName,
      };
  }
}
