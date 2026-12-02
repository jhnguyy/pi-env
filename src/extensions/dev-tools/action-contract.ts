import { Type } from "typebox";
import type { ToolCapability } from "../../packages/pi/tool-adapter/agent-tools";

export const DevToolsAction = {
  Diagnostics: "diagnostics",
  Hover: "hover",
  Definition: "definition",
  Implementation: "implementation",
  References: "references",
  Rename: "rename",
  IncomingCalls: "incoming-calls",
  OutgoingCalls: "outgoing-calls",
  Symbols: "symbols",
  Status: "status",
} as const;
export type DevToolsAction = (typeof DevToolsAction)[keyof typeof DevToolsAction];

export const DevToolsPathMode = {
  None: "none",
  Single: "single",
  Many: "many",
} as const;
export type DevToolsPathMode = (typeof DevToolsPathMode)[keyof typeof DevToolsPathMode];

export interface DevToolsActionContract {
  readonly pathMode: DevToolsPathMode;
  readonly requiresPath: boolean;
  readonly needsPosition: boolean;
  readonly requiresPathOrQuery: boolean;
  readonly requiresNewName: boolean;
  readonly capability: ToolCapability;
}

const READ_ACTION_CONTRACT = {
  requiresNewName: false,
  capability: "read",
} as const;

const POSITION_ACTION_CONTRACT = {
  ...READ_ACTION_CONTRACT,
  pathMode: DevToolsPathMode.Single,
  requiresPath: true,
  needsPosition: true,
  requiresPathOrQuery: false,
} as const;

export const DEV_TOOLS_ACTION_CONTRACTS = {
  [DevToolsAction.Diagnostics]: {
    ...READ_ACTION_CONTRACT,
    pathMode: DevToolsPathMode.Many,
    requiresPath: true,
    needsPosition: false,
    requiresPathOrQuery: false,
  },
  [DevToolsAction.Hover]: POSITION_ACTION_CONTRACT,
  [DevToolsAction.Definition]: POSITION_ACTION_CONTRACT,
  [DevToolsAction.Implementation]: POSITION_ACTION_CONTRACT,
  [DevToolsAction.References]: POSITION_ACTION_CONTRACT,
  [DevToolsAction.Rename]: {
    ...POSITION_ACTION_CONTRACT,
    requiresNewName: true,
    capability: "write",
  },
  [DevToolsAction.IncomingCalls]: POSITION_ACTION_CONTRACT,
  [DevToolsAction.OutgoingCalls]: POSITION_ACTION_CONTRACT,
  [DevToolsAction.Symbols]: {
    ...READ_ACTION_CONTRACT,
    pathMode: DevToolsPathMode.Single,
    requiresPath: false,
    needsPosition: false,
    requiresPathOrQuery: true,
  },
  [DevToolsAction.Status]: {
    ...READ_ACTION_CONTRACT,
    pathMode: DevToolsPathMode.None,
    requiresPath: false,
    needsPosition: false,
    requiresPathOrQuery: false,
  },
} as const satisfies Record<DevToolsAction, DevToolsActionContract>;

export const DEV_TOOLS_ACTIONS = Object.values(DevToolsAction);
export const DEV_TOOLS_TOOL_DESCRIPTIONS = {
  action: "Action to perform",
  path:
    "Absolute path to the file. Required for diagnostics, hover, definition, implementation, references, rename, call hierarchy, and document symbols. " +
    "For diagnostics, pass an array to check all files in one call.",
  line: "Line number in the file, 1-indexed. Required for hover, definition, implementation, references, rename, and call hierarchy.",
  character:
    "Column number on the line, 1-indexed. Required for hover, definition, implementation, references, rename, and call hierarchy.",
  query: "Search query for workspace symbols (action=symbols without path).",
  newName: "New symbol name. Required for rename.",
} as const;

export function getActionContract(action: DevToolsAction): DevToolsActionContract {
  return DEV_TOOLS_ACTION_CONTRACTS[action];
}

function positionInteger(description: string) {
  return Type.Integer({ minimum: 1, description });
}

export const hoverParameters = Type.Object({
  path: Type.String({ description: "Absolute path to a file in the authorized workspace." }),
  line: positionInteger("Line number in the file, 1-indexed."),
  character: positionInteger("Column number on the line, 1-indexed."),
});

export const devToolsParameters = Type.Object({
  action: Type.Enum(DEV_TOOLS_ACTIONS, {
    type: "string",
    description: DEV_TOOLS_TOOL_DESCRIPTIONS.action,
  }),
  path: Type.Optional(
    Type.Union([Type.String(), Type.Array(Type.String())], {
      description: DEV_TOOLS_TOOL_DESCRIPTIONS.path,
    }),
  ),
  line: Type.Optional(positionInteger(DEV_TOOLS_TOOL_DESCRIPTIONS.line)),
  character: Type.Optional(positionInteger(DEV_TOOLS_TOOL_DESCRIPTIONS.character)),
  query: Type.Optional(
    Type.String({
      description: DEV_TOOLS_TOOL_DESCRIPTIONS.query,
    }),
  ),
  newName: Type.Optional(
    Type.String({
      minLength: 1,
      description: DEV_TOOLS_TOOL_DESCRIPTIONS.newName,
    }),
  ),
});
