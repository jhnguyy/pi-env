import initSubagent from "../index";
import type { SubagentSessionRuntimeDependencies } from "../session-runtime";

export function createSubagentHarness(
  dependencies: SubagentSessionRuntimeDependencies = {},
  getSettings: () => unknown = () => ({}),
) {
  const tools = new Map<string, any>();
  const handlers = new Map<string, (...args: any[]) => any>();
  const commands = new Map<string, any>();
  const pi = {
    getAllTools: () => [],
    getSettings,
    appendEntry: () => {},
    appendUsage: () => {},
    registerTool: (tool: any) => tools.set(tool.name, tool),
    registerCommand: (name: string, command: any) => commands.set(name, command),
    on: (event: string, handler: (...args: any[]) => any) => handlers.set(event, handler),
    events: {
      emit: () => {},
      on: () => {},
    },
  };
  initSubagent(pi as any, dependencies);
  return { tools, handlers, commands };
}
