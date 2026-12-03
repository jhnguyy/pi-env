import { realpathSync, statSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  getAgentDir,
  ProjectTrustStore,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";

import { Result } from "effect";
import type { ResolvedSubagentRun } from "./execution-types";

export interface SubagentParams {
  /** Human-readable child-session name; required by the public tool schema and persisted as `sub-<slug>`. */
  name?: string;
  task: string;
  tools?: string[];
  model?: string;
  system_prompt?: string;
  /** Optional absolute working directory for child discovery, tools, and execution. */
  cwd?: string;
}

function defaultCwd(cwd: string): string {
  try {
    return realpathSync(cwd);
  } catch {
    return cwd;
  }
}

export function resolveEffectiveCwd(
  cwd: string | undefined,
  parentCwd: string,
): Result.Result<string, string> {
  if (!cwd) return Result.succeed(defaultCwd(parentCwd));
  if (!isAbsolute(cwd)) return Result.fail(`Invalid cwd: "${cwd}" is not an absolute path.`);
  try {
    const canonical = realpathSync(cwd);
    return statSync(canonical).isDirectory()
      ? Result.succeed(canonical)
      : Result.fail(`Invalid cwd: "${cwd}" is not a directory.`);
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return Result.fail(`Invalid cwd: "${cwd}" could not be resolved: ${message}`);
  }
}

export function isProjectTrustedForCwd(
  ctx: Pick<ExtensionContext, "cwd" | "isProjectTrusted">,
  cwd: string,
): boolean {
  if (defaultCwd(ctx.cwd) === cwd) return ctx.isProjectTrusted?.() === true;
  return new ProjectTrustStore(getAgentDir()).get(cwd) === true;
}

/** Native child services own tool and model resolution. */
export function resolveSubagentRun(
  params: SubagentParams,
  parentCwd: string,
): Result.Result<ResolvedSubagentRun, string> {
  return Result.map(resolveEffectiveCwd(params.cwd, parentCwd), (cwd) => ({
    name: params.name ?? "unnamed",
    task: params.task,
    cwd,
    toolNames: params.tools,
    modelOverride: params.model,
    systemPrompt: params.system_prompt,
  }));
}
