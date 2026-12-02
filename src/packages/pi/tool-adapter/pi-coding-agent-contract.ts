import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

import type { ToolContract } from "../../tool-contract/tool-contract";

export type PiToolErrorResult<Params, Details> = (
  cause: unknown,
  params: Params,
) => AgentToolResult<Details>;

function progressResult(message: string): AgentToolResult<{ phase: string }> {
  return { content: [{ type: "text", text: message }], details: { phase: message } };
}

export function toPiTool<Params, Details = unknown, Schema extends TSchema = TSchema>(
  contract: ToolContract<Params, Details, Schema>,
  onError?: PiToolErrorResult<Params, Details>,
): ToolDefinition<Schema, Details, any> {
  return {
    name: contract.name,
    label: contract.label,
    description: contract.description,
    parameters: contract.parameters,
    async execute(_toolCallId, params, signal, onUpdate, ctx) {
      try {
        return await contract.execute(params, {
          cwd: ctx.cwd,
          signal,
          progress: (message) => onUpdate?.(progressResult(message) as AgentToolResult<Details>),
        });
      } catch (cause) {
        if (!onError) throw cause;
        return onError(cause, params);
      }
    },
  };
}
