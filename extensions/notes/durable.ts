import { defineExtension, section } from "@earendil-works/pi-durable";
import { toDurableTool } from "../_shared/pi-durable-contract";
import * as Contract from "./contract";
import type * as Domain from "./domain";

export type { NotesProvider } from "./domain";

/** The host supplies storage and credentials; this entry point reads no CLI settings or local vault paths. */
export function createDurableNotesExtension(
  source: Domain.NotesProvider | (() => Domain.NotesProvider),
  options: Contract.NotesContractOptions = {},
) {
  const contract = Contract.createNotesContract(source, options);
  return defineExtension({
    name: "pi-env.notes",
    sections: [section("notes", () => Contract.NOTES_PROMPT_GUIDELINES.join("\n"))],
    tools: [
      // Notes includes mutations that must not repeat after an uncertain outcome.
      toDurableTool(contract, { replay: "unsafe" }),
    ],
  });
}
