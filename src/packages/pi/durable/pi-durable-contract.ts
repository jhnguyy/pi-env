import type { ToolExecutionResult, ToolRegistration } from "@earendil-works/pi-durable";
import type { TSchema } from "typebox";

import type { ToolContract } from "../../tool-contract/tool-contract";

export function toDurableTool<Params, Details, Schema extends TSchema>(
  contract: ToolContract<Params, Details, Schema>,
  options: { readonly replay: NonNullable<ToolRegistration["replay"]> },
): ToolRegistration<Schema> {
  return {
    name: contract.name,
    description: contract.description,
    parameters: contract.parameters,
    replay: options.replay,
    async execute(args, api, context) {
      const agent = await api.agent(context);
      // Durable validates the shared schema; pi-schema does not infer every TypeBox kind.
      const { content, details, isError } = await contract.execute(args as Params, {
        cwd: agent.cwd ?? ".",
        signal: context.abortSignal,
        progress: (message) => api.output(message),
      });
      // Optional fields can be undefined in a tool result but not in persisted JSON.
      const json = JSON.stringify(details);
      return {
        output: content,
        ...(isError === undefined ? {} : { isError }),
        ...(json === undefined
          ? {}
          : { details: JSON.parse(json) as ToolExecutionResult["details"] }),
      };
    },
  };
}
