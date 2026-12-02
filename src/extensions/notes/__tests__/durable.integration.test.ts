import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type FauxResponseStep,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  ToolResultEntry,
  type Storage,
} from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { toDurableTool } from "../../../packages/pi/durable/pi-durable-contract";
import { createNotesContract } from "../contract";
import { NotesProviderError, type NotesProvider } from "../domain";
import * as TempDir from "../../../packages/test-support/temp-dir";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const context = BACKGROUND_CONTEXT;
const done = fauxAssistantMessage("done");
const call = (args: Parameters<typeof fauxToolCall>[1]) =>
  fauxAssistantMessage(fauxToolCall("notes", args), { stopReason: "toolUse" });

function provider(): NotesProvider {
  const unexpected = async (): Promise<never> => {
    throw new Error("Unexpected provider operation");
  };
  return {
    id: "injected",
    index: unexpected,
    list: unexpected,
    read: vi.fn(unexpected),
    search: unexpected,
    write: vi.fn(unexpected),
    delete: unexpected,
  };
}

async function open(
  source: NotesProvider,
  responses: FauxResponseStep[],
  storage: Storage = new MemoryStorage(),
) {
  const faux = fauxProvider();
  faux.setResponses(responses);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    defineExtension({
      name: "fixture.notes",
      tools: [toDurableTool(createNotesContract(source), { replay: "unsafe" })],
    }),
  );
  const harness = await Harness.open(storage, { models, registry }, context);
  onTestFinished(() => harness.close(context));
  const root = await harness.root(context, {
    agent: { model: { provider: "faux", modelId: "faux-1" } },
  });
  return { harness, root };
}

describe("durable notes lifecycle", () => {
  it("preserves a provider denial as a Durable tool error", async () => {
    const { root } = await open(
      {
        ...provider(),
        async read() {
          throw new NotesProviderError({ code: "io", message: "Vault access denied" });
        },
      },
      [call({ action: "read", path: "wiki/topic.md" }), done],
    );
    const submission = await root.submit({ type: "input", content: "read the note" }, context);
    expect(await submission.wait(context)).toMatchObject({ status: "done" });
    const { items } = await root.entries({}, 100, undefined, context);
    expect(items.find(ToolResultEntry.is)).toMatchObject({
      model: [{ isError: true }],
      data: {
        diagnostics: expect.arrayContaining([
          { code: "tool_error", severity: "error", message: "Vault access denied" },
        ]),
      },
    });
  });

  it("does not repeat an interrupted mutation after reopening durable storage", async () => {
    const directory = await TempDir.forTest("pi-env-notes-durable-");
    const source = provider();
    const performed = deferred<void>();
    vi.mocked(source.write).mockImplementationOnce(async (_request, signal) => {
      if (!signal) throw new Error("Missing cancellation");
      // The external effect happened, but its confirmation has not reached the harness.
      performed.resolve();
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      });
    });
    const path = join(directory, "session.sqlite");
    const initial = await open(
      source,
      [
        call({
          action: "write",
          path: "wiki/topic.md",
          content: "update",
          revision: "rev-1",
        }),
      ],
      await openNodeSqliteStorage(path),
    );
    const submission = await initial.root.submit({ type: "input", content: "update" }, context);
    await performed.promise;
    await initial.harness.close(context);
    const next = await open(source, [done], await openNodeSqliteStorage(path));
    const resumed = await next.harness.submission(submission.id, context);
    expect(await resumed?.wait(context)).toMatchObject({ status: "done" });
    expect(source.write).toHaveBeenCalledOnce();
    const { items } = await next.root.entries({}, 100, undefined, context);
    expect(items.find(ToolResultEntry.is)?.model?.[0]).toMatchObject({ isError: true });
  });

  it("passes cancellation to the provider and waits for it to stop", async () => {
    const reached = deferred<AbortSignal>();
    const cleaning = deferred<void>();
    const release = deferred<void>();
    let stopped = false;
    const { root } = await open(
      {
        ...provider(),
        async read(_path, signal) {
          if (!signal) throw new Error("Missing cancellation");
          reached.resolve(signal);
          try {
            await new Promise<void>((_resolve, reject) => {
              signal.addEventListener("abort", () => reject(signal.reason), { once: true });
            });
          } finally {
            cleaning.resolve();
            await release.promise;
            stopped = true;
          }
          throw new Error("Read should have been aborted");
        },
      },
      [call({ action: "read", path: "wiki/topic.md" }), done],
    );
    const submission = await root.submit({ type: "input", content: "read" }, context);
    const signal = await reached.promise;
    const stoppedAtAbort = root.abort(context).then(() => stopped);
    await cleaning.promise;
    release.resolve();
    expect(await stoppedAtAbort).toBe(true);
    expect(signal.aborted).toBe(true);
    expect(await submission.wait(context)).toMatchObject({
      status: "unanswered",
      reason: "aborted",
    });
  });
});
