import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

import type { ToolContract } from "../../tool-contract/tool-contract";
import * as ToolRender from "../tool-rendering/tool-render";

interface PiRegistrationHost {
  registerTool(tool: ToolDefinition<any, any, any>): void;
}

type PiOnlyOptions<Schema extends TSchema, Details> = Pick<
  ToolRender.PublicPiToolDefinition<Schema, Details>,
  "renderCall" | "renderResult" | "promptSnippet" | "promptGuidelines" | "exposure" | "namespace"
>;

export function registerContractTool<Params, Details = unknown, Schema extends TSchema = TSchema>(
  pi: PiRegistrationHost,
  options: {
    contract: ToolContract<Params, Details, Schema>;
    piOptions: PiOnlyOptions<Schema, Details>;
    onError?: (cause: unknown, params: Params) => AgentToolResult<Details>;
  },
): void {
  const { contract, piOptions, onError } = options;
  ToolRender.registerPublicTool<Schema, Details>(pi, {
    name: contract.name,
    label: contract.label,
    description: contract.description,
    parameters: contract.parameters,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      try {
        return await contract.execute(params, {
          cwd: ctx.cwd,
          signal,
          progress: (message) =>
            onUpdate?.({
              content: [{ type: "text", text: message }],
              details: { phase: message },
            } as AgentToolResult<Details>),
        });
      } catch (cause) {
        if (!onError) throw cause;
        return onError(cause, params);
      }
    },
    ...piOptions,
  });
}
