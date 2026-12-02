import { realpath, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import type { Static } from "typebox";
import { formatError } from "../../packages/errors/errors";
import { isResolvedPathContained } from "../../packages/filesystem/path-containment";
import { txt } from "../../packages/tool-contract/result";
import { defineToolContract } from "../../packages/tool-contract/tool-contract";
import { DevToolsAction, hoverParameters } from "./action-contract";
import { formatHover } from "./formatters";
import type { DaemonRequest, HoverResult, LspResult } from "./protocol";
import { buildClientRequest } from "./request";

export interface WorkspaceHoverService {
  /** The host selects this canonical root and isolates the daemon's filesystem access. */
  readonly canonicalRoot: string;
  /** Wait for a request on the host-owned service. Abort only this caller's wait. */
  readonly call: (
    request: Omit<DaemonRequest, "id"> & { action: typeof DevToolsAction.Hover },
    signal?: AbortSignal,
  ) => Promise<LspResult>;
}

export function createHoverContract({ canonicalRoot, call }: WorkspaceHoverService) {
  if (!isAbsolute(canonicalRoot)) throw new Error("Workspace root must be an absolute path.");

  return defineToolContract<
    Static<typeof hoverParameters>,
    HoverResult | null,
    typeof hoverParameters
  >({
    name: "dev-tools-hover",
    label: "Dev Tools Hover",
    description: "Read language-server hover information at a position in a workspace file.",
    parameters: hoverParameters,
    async execute({ path, line, character }, { signal }) {
      try {
        // The host binds the workspace when creating the tool; caller cwd is not authority.
        const target =
          typeof path === "string" &&
          isAbsolute(path) &&
          isResolvedPathContained(canonicalRoot, path)
            ? await realpath(path).catch(() => null)
            : null;
        if (
          target === null ||
          !isResolvedPathContained(canonicalRoot, target) ||
          !(await stat(target).catch(() => null))?.isFile()
        ) {
          throw new Error("Hover requires a regular file within the authorized workspace.");
        }

        const request = buildClientRequest({
          action: DevToolsAction.Hover,
          path: target,
          line,
          character,
        });
        signal?.throwIfAborted();
        const result = await call(request, signal);
        signal?.throwIfAborted();
        if (result.action !== DevToolsAction.Hover) throw new Error("Expected a hover response.");
        return { content: [txt(formatHover(result))], details: result };
      } catch (cause) {
        signal?.throwIfAborted();
        return { content: [txt(formatError(cause))], details: null, isError: true };
      }
    },
  });
}
