import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import type { TSchema } from "typebox";

export type ToolProgress = (message: string) => void;

export interface DomainToolContext {
  cwd: string;
  signal?: AbortSignal;
  progress?: ToolProgress;
}

export interface DomainToolResult<Details = unknown> {
  content: (TextContent | ImageContent)[];
  details: Details;
  isError?: boolean;
}

export type DomainToolExecutor<Params, Details = unknown> = (
  params: Params,
  context: DomainToolContext,
) => Promise<DomainToolResult<Details>>;

export interface ToolContract<Params, Details = unknown, Schema extends TSchema = TSchema> {
  name: string;
  label: string;
  description: string;
  parameters: Schema;
  execute: DomainToolExecutor<Params, Details>;
}

export function defineToolContract<Params, Details, Schema extends TSchema>(
  contract: ToolContract<Params, Details, Schema>,
): ToolContract<Params, Details, Schema> {
  return {
    ...contract,
    execute(params, context) {
      if (context.signal?.aborted) return Promise.reject(context.signal.reason);
      // Once admitted, the executor owns settlement, including on abort.
      return contract.execute(params, context);
    },
  };
}
