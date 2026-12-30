import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Effect } from "effect";

import { loadNotesSettingsEffect } from "./config";
import type * as Contract from "./contract";
import * as CodingAgent from "./coding-agent";
import * as Provider from "./provider";
import { registerNotesProviderEventBridge } from "./provider-events";
import { resolveNotesProvider } from "./provider-registry";
import * as AgentTools from "../../packages/pi/tool-adapter/agent-tools";
import * as RegisterContractTool from "../../packages/pi/tool-adapter/register-contract-tool";

export { NotesProviderError } from "../../packages/notes/domain";
export { NotesProviderEvent } from "./provider-events";
export type { NotesProviderRegistration } from "./provider-events";
export { registerNotesProvider } from "./provider-registry";
export type {
  NoteDocument,
  NoteEntry,
  NoteSearchResult,
  NotesDeleteRequest,
  NotesListRequest,
  NotesListResponse,
  NotesListResult,
  NotesMutationResult,
  NotesProvider,
  NotesProviderErrorCode,
  NotesSearchRequest,
  NotesWriteRequest,
} from "../../packages/notes/domain";

export default function (pi: ExtensionAPI): void {
  let unregisterExternal: (() => void) | undefined;
  const disposeExternal = () => {
    unregisterExternal?.();
    unregisterExternal = undefined;
  };
  pi.on(AgentTools.PiEvent.SessionStart, async () => {
    disposeExternal();
    unregisterExternal = await activateNotesExtension(pi);
  });
  pi.on(AgentTools.PiEvent.SessionShutdown, disposeExternal);
}

export async function activateNotesExtension(pi: ExtensionAPI): Promise<(() => void) | undefined> {
  const settings = await Effect.runPromise(loadNotesSettingsEffect(pi.getSettings()));
  if (settings === null) return undefined;

  const builtin = await Provider.createConfiguredBuiltinProvider(settings);
  const unregisterExternal = registerNotesProviderEventBridge(pi);
  const contract = CodingAgent.createCodingAgentNotesContract(
    () => builtin ?? resolveNotesProvider(settings.provider),
  );

  RegisterContractTool.registerContractTool(pi, {
    contract,
    piOptions: {
      renderCall(args, theme) {
        let text = theme.fg("toolTitle", theme.bold("notes"));
        text += ` ${theme.fg("accent", String(args.action))}`;
        if (args.path) text += ` ${theme.fg("muted", String(args.path))}`;
        const query = "query" in args ? args.query : undefined;
        if (query) text += ` ${theme.fg("muted", `q=${String(query)}`)}`;
        return new Text(text, 0, 0);
      },
      renderResult(result, { expanded }, theme, context) {
        const rawText = result.content
          .filter((item) => item.type === "text")
          .map((item) => item.text)
          .join("\n");
        if (expanded) return new Text(rawText, 0, 0);

        const details = result.details as Contract.NotesToolDetails | undefined;
        const count = details?.items?.length ?? details?.results?.length;
        const suffix = count === undefined ? "" : ` (${count})`;
        const subject = context.args.path ? ` ${String(context.args.path)}` : "";
        return new Text(
          theme.fg("success", `✓ notes ${String(context.args.action)}${subject}${suffix}`),
          0,
          0,
        );
      },
    },
  });

  return unregisterExternal;
}
