import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

import * as CodingAgentContract from "./pi-coding-agent-contract";
import type { ToolContract } from "./tool-contract";
import * as ToolRender from "./tool-render";

interface PiRegistrationHost {
  registerTool(tool: ToolDefinition<any, any, any>): void;
}

type PiOnlyOptions<Schema extends TSchema, Details> = CodingAgentContract.PublicPiToolUi<
  Schema,
  Details
> & {
  promptSnippet?: string;
  promptGuidelines?: string[];
  exposure?: ToolDefinition["exposure"];
  namespace?: ToolDefinition["namespace"];
};

export function registerContractTool<Params, Details = unknown, Schema extends TSchema = TSchema>(
  pi: PiRegistrationHost,
  options: {
    contract: ToolContract<Params, Details, Schema>;
    piOptions: PiOnlyOptions<Schema, Details>;
  },
): void {
  const { contract, piOptions } = options;
  const piTool: ToolRender.PublicPiToolDefinition<Schema, Details, any> = {
    ...CodingAgentContract.toPiTool(contract, piOptions),
    promptSnippet: piOptions.promptSnippet,
    promptGuidelines: piOptions.promptGuidelines,
    exposure: piOptions.exposure,
    namespace: piOptions.namespace,
    renderCall: piOptions.renderCall,
    renderResult: piOptions.renderResult,
  };

  ToolRender.registerPublicTool(pi, piTool);
}
