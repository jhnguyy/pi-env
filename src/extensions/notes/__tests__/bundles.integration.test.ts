import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, it, vi } from "vitest";
import type * as Contract from "../contract";
import type * as Domain from "../../../packages/notes/domain";

const built = (entry: string) => pathToFileURL(resolve("src/extensions/notes/dist", entry)).href;

it("creates a missing file on append when the provider throws the public entry's not-found error", async () => {
  // Each package entry bundles its own error class, so the contract must not rely on instanceof.
  const { NotesProviderError } = (await import(built("index.js"))) as typeof Domain;
  const { createNotesContract } = (await import(built("contract.js"))) as typeof Contract;
  const write = vi.fn(async (request: Domain.NotesWriteRequest) => ({
    path: request.path,
    revision: "created",
  }));
  const provider: Domain.NotesProvider = {
    id: "external",
    list: async () => ({ entries: [] }),
    read: async (path) => {
      throw new NotesProviderError({ code: "not-found", message: `Missing ${path}` });
    },
    search: async () => [],
    write,
    delete: async (request) => ({ path: request.path }),
  };

  await createNotesContract(provider).execute(
    { action: "append", path: "wiki/new.md", text: "fresh" },
    { cwd: "/repo" },
  );
  expect(write).toHaveBeenCalledWith(
    { path: "wiki/new.md", content: "fresh", expectedRevision: null },
    undefined,
  );
});
