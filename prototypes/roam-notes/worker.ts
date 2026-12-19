import { agentKind, agentTool, defineFacet, obj, opt, str } from "@earendil-works/p4/v1";
import { defineTool, switchedTools } from "@earendil-works/p4/v1/worker/harness";
import {
  createNotesContract,
  NOTES_DESCRIPTION,
  NOTES_PARAMETERS,
  type NotesParams,
} from "../../src/extensions/notes/contract.ts";
import { createServiceProvider } from "./service.ts";
import { mutations, reader, reads, writer } from "./plugin.ts";

const contract = createNotesContract(createServiceProvider);
type Field = Exclude<keyof NotesParams, "action">;
function parameters(required: Field[], optional: Field[] = []) {
  return {
    type: "object",
    additionalProperties: false,
    required,
    properties: Object.fromEntries(
      [...required, ...optional].map((key) => [key, NOTES_PARAMETERS.properties[key]]),
    ),
  };
}
const schemas = {
  read: parameters([], ["path", "cursor", "limit"]),
  search: parameters(["query"], ["limit"]),
  write: parameters(["path", "content", "revision"]),
  edit: parameters(["path", "revision", "edits"]),
  append: parameters(["path", "text"], ["kind"]),
  delete: parameters(["path", "revision"]),
};

function verb(action: NotesParams["action"]) {
  const reading = action === "read" || action === "search";
  return defineTool({
    name: agentTool(reading ? reader.name : writer.name, action),
    description: `Notes: ${action}.`,
    parameters: schemas[action],
    structuredOutputSchema: obj({
      text: str(),
      path: opt(str()),
      revision: opt(str()),
      nextCursor: opt(str()),
    }),
    replay: reading ? "safe" : "unsafe",
    async execute(args, _api, context) {
      // Roam validates the projected JSON schema. Only the verb supplies the action.
      const { content, details } = await contract.execute(
        { ...(args as Omit<NotesParams, "action">), action },
        { cwd: ".", signal: context.abortSignal },
      );
      const block = content[0];
      if (block?.type !== "text") throw new Error("Expected a Notes text page.");
      return {
        output: [block],
        structuredOutput: {
          text: block.text,
          ...(details.path !== undefined && { path: details.path }),
          ...(details.revision !== undefined && { revision: details.revision }),
          ...(details.nextCursor !== undefined && { nextCursor: details.nextCursor }),
        },
      };
    },
  });
}
export default defineFacet((_host, self) => {
  switchedTools(self, reader, reads.map(verb), {
    name: agentKind(reader.name),
    description: "Read and search notes.",
    instructions: NOTES_DESCRIPTION,
  });
  switchedTools(self, writer, mutations.map(verb), {
    name: agentKind(writer.name),
    description:
      "Change notes. After an interrupted mutation, read back before deciding whether to retry.",
    instructions: NOTES_DESCRIPTION,
  });
});
