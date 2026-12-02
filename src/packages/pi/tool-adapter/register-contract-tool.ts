import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

import * as CodingAgentContract from "./pi-coding-agent-contract";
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
    onError?: CodingAgentContract.PiToolErrorResult<Params, Details>;
  },
): void {
  const { contract, piOptions, onError } = options;
  ToolRender.registerPublicTool(pi, {
    ...CodingAgentContract.toPiTool(contract, onError),
    ...piOptions,
  });
}
