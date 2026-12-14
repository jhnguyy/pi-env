/**
 * dev-tools extension — registers language-server-backed code intelligence.
 *
 * Use the interactive tool for diagnostics, navigation, symbol rename, call
 * hierarchy, and symbols. Diagnostics are useful before commit or review.
 */

import type { Static } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { formatResult } from "./action-presentation";
import { LspClient } from "./client";
import { registerDevToolsLifecycle } from "./lifecycle";
import { renderDevToolsCall, renderDevToolsResult } from "./renderers";
import { txt } from "../../packages/tool-contract/result";
import { registerPublicTool } from "../../packages/pi/tool-rendering/tool-render";
import { formatError } from "../../packages/errors/errors";
import * as Request from "./request";
import { devToolsParameters } from "./action-contract";
import { registerCleanupCommand } from "./cleanup";
import { registerCloseout } from "./closeout";

// ─── Extension ────────────────────────────────────────────────────────────────

type DevToolsRegistrationApi = Pick<ExtensionAPI, "exec" | "registerCommand" | "registerTool">;

export function registerDevTools(pi: DevToolsRegistrationApi, client = new LspClient()) {
  registerCleanupCommand(pi);
  registerCloseout(pi);

  // ─── dev-tools tool ───────────────────────────────────────────────────────

  const description =
    "Language-server code intelligence for TypeScript/JavaScript, Bash, and Nix: diagnostics, hover, " +
    "definitions, implementations, references, symbol rename, call hierarchy, and document/workspace symbols. " +
    "Prefer it over text search for symbol orientation, definitions, references, and caller impact in those " +
    "languages; use rg for text patterns. Rename applies workspace edits to disk; use edit for non-symbol text. " +
    "Diagnostics accepts multiple paths in one call. A shared daemon starts typescript-language-server, " +
    "bash-language-server, and nil on first use.";

  type DevToolsToolParameters = typeof devToolsParameters;

  /** Execute the native dev-tools action, including rename. */
  async function executeDevTools(_toolCallId: string, params: Static<DevToolsToolParameters>) {
    try {
      const result = await client.call(Request.buildClientRequest(params));
      return { content: [txt(formatResult(result))], details: result };
    } catch (e) {
      return { content: [txt(formatError(e))], details: null, isError: true };
    }
  }

  registerPublicTool(pi, {
    name: "dev-tools",
    label: "Dev Tools",
    exposure: "deferred",
    namespace: { name: "pi-env", description: "Local analysis, session, web, and issue tools" },
    description: description,
    parameters: devToolsParameters,
    async execute(toolCallId, params, _signal) {
      return executeDevTools(toolCallId, params);
    },
    renderCall(args, theme, _ctx) {
      return renderDevToolsCall(args, theme);
    },
    renderResult(result, opts, theme, context) {
      return renderDevToolsResult(result, opts, theme, context);
    },
  });
}

export default function initDevTools(pi: ExtensionAPI): void {
  registerDevTools(pi);
  // ─── post-edit lifecycle ─────────────────────────────────────────────────
  registerDevToolsLifecycle(pi);
}
