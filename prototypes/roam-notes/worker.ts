import { agentKind, agentTool, defineFacet, described, obj, str } from "@earendil-works/p4/v1";
import { defineTool, switchedTools } from "@earendil-works/p4/v1/worker/harness";
import { createNotesContract } from "@pi-env/notes/contract";
import { tools } from "./plugin.ts";

async function unavailable(): Promise<never> {
  throw new Error("Only fixture file reads are available.");
}
const contract = createNotesContract({
  id: "fixture",
  async read(path: string) {
    if (path !== "wiki/example.md") throw new Error("No such fixture note.");
    return { path, revision: "r1", content: "Read-only fixture." };
  },
  list: unavailable,
  search: unavailable,
  write: unavailable,
  delete: unavailable,
});

const read = defineTool({
  name: agentTool(tools.name, "read"),
  description: "Read the example Markdown file with its path and revision.",
  parameters: obj({
    path: described(str({ min: 1, max: 1024 }), "The fixture file: wiki/example.md."),
  }),
  structuredOutputSchema: str(),
  replay: "safe",
  async execute({ path }, _api, context) {
    const { content } = await contract.execute(
      { action: "read", path },
      { cwd: ".", signal: context.abortSignal },
    );
    const block = content[0];
    if (block?.type !== "text") throw new Error("Expected a Notes text page.");
    return { output: content, structuredOutput: block.text };
  },
});

export default defineFacet((_host, self) => {
  switchedTools(self, tools, [read], {
    name: agentKind(tools.name),
    description: "One read-only fixture note.",
  });
});
