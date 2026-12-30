import { mkdir } from "node:fs/promises";
import path from "node:path";
import * as TempDir from "../../../packages/test-support/temp-dir";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";

import notesExtension, { NotesProviderEvent } from "../index";
import type { NotesProvider } from "../../../packages/notes/domain";
import { resolveNotesProvider } from "../provider-registry";
import * as AgentTools from "../../../packages/pi/tool-adapter/agent-tools";

const shutdowns: Array<() => void> = [];

afterEach(async () => {
  const failures: unknown[] = [];
  for (const shutdown of shutdowns.splice(0)) {
    try {
      shutdown();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length) throw new AggregateError(failures, "Notes extension fixture cleanup failed");
});

function harness(settings: Record<string, unknown>) {
  const tools: any[] = [];
  const sessionHandlers: Array<(event: unknown, ctx: ExtensionContext) => Promise<void> | void> =
    [];
  const shutdownHandlers: Array<(event: unknown, ctx: ExtensionContext) => Promise<void> | void> =
    [];
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>();
  let runtimeReady = false;
  const testHarness = {
    tools,
    pi: {
      getSettings() {
        if (!runtimeReady) {
          throw new Error("Extension runtime not initialized.");
        }
        return settings;
      },
      registerTool(tool: any) {
        tools.push(tool);
      },
      events: {
        on(event: string, handler: (payload: unknown) => void) {
          eventHandlers.set(event, [...(eventHandlers.get(event) ?? []), handler]);
          return () => {
            eventHandlers.set(
              event,
              (eventHandlers.get(event) ?? []).filter((candidate) => candidate !== handler),
            );
          };
        },
        emit(event: string, payload: unknown) {
          for (const handler of eventHandlers.get(event) ?? []) handler(payload);
        },
      },
      on(event: string, handler: (event: unknown, ctx: ExtensionContext) => Promise<void> | void) {
        if (event === AgentTools.PiEvent.SessionStart) sessionHandlers.push(handler);
        if (event === AgentTools.PiEvent.SessionShutdown) shutdownHandlers.push(handler);
      },
    },
    async startSession() {
      runtimeReady = true;
      for (const handler of sessionHandlers) {
        await handler({ type: AgentTools.PiEvent.SessionStart, reason: "startup" }, {
          cwd: "/repo",
        } as ExtensionContext);
      }
    },
    shutdownSession() {
      for (const handler of shutdownHandlers) {
        void handler({ type: AgentTools.PiEvent.SessionShutdown, reason: "reload" }, {
          cwd: "/repo",
        } as ExtensionContext);
      }
    },
  };
  notesExtension(testHarness.pi as any);
  shutdowns.push(() => testHarness.shutdownSession());
  return testHarness;
}

function externalProvider(id: string): NotesProvider {
  return {
    id,
    list: async () => ({ entries: [] }),
    read: async (notePath) => ({ path: notePath, content: "", revision: "revision" }),
    search: async () => [],
    write: async (request) => ({ path: request.path, revision: "next" }),
    delete: async (request) => ({ path: request.path }),
  };
}

describe("notes extension", () => {
  it("does not register a tool without notes settings", async () => {
    const testHarness = harness({});

    await testHarness.startSession();

    expect(testHarness.tools).toEqual([]);
  });

  it("resolves an external provider registered after activation", async () => {
    const testHarness = harness({ notes: { provider: "notes-assistant" } });
    await testHarness.startSession();
    const tool = testHarness.tools[0];
    await expect(
      tool.execute("call", { action: "read" }, undefined, undefined, { cwd: "/repo" }),
    ).rejects.toThrow("not registered");
    const external: NotesProvider = {
      id: "notes-assistant",
      list: async () => [{ path: "remote/notes.md" }],
      read: async (notePath) => ({ path: notePath, content: "", revision: "revision" }),
      search: async () => [],
      write: async (request) => ({ path: request.path, revision: "next" }),
      delete: async (request) => ({ path: request.path }),
    };
    testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: external });
    await expect(
      tool.execute("call", { action: "read" }, undefined, undefined, { cwd: "/repo" }),
    ).resolves.toMatchObject({
      details: { items: [{ kind: "folder", path: "remote/", notes: 1 }] },
    });
  });

  it("discovers a provider registered through the discovery event", async () => {
    const testHarness = harness({ notes: { provider: "notes-assistant" } });
    const external: NotesProvider = {
      id: "notes-assistant",
      list: async () => ({ entries: [] }),
      read: async (notePath) => ({ path: notePath, content: "", revision: "revision" }),
      search: async () => [],
      write: async (request) => ({ path: request.path, revision: "next" }),
      delete: async (request) => ({ path: request.path }),
    };
    testHarness.pi.events.on(NotesProviderEvent.Discover, () => {
      testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: external });
    });

    await testHarness.startSession();

    await expect(
      testHarness.tools[0].execute("call", { action: "read" }, undefined, undefined, {
        cwd: "/repo",
      }),
    ).resolves.toMatchObject({ details: { items: [] } });
  });
  it("replaces reloaded event providers and removes the bridge on shutdown", async () => {
    const testHarness = harness({ notes: { provider: "notes-assistant" } });
    await testHarness.startSession();
    const first = externalProvider("notes-assistant");
    const second = externalProvider("notes-assistant");

    expect(() => testHarness.pi.events.emit(NotesProviderEvent.Register, {})).not.toThrow();
    testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: first });
    testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: second });
    expect(resolveNotesProvider("notes-assistant")).toBe(second);

    testHarness.shutdownSession();
    expect(() => resolveNotesProvider("notes-assistant")).toThrow("not registered");
    testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: first });
    expect(() => resolveNotesProvider("notes-assistant")).toThrow("not registered");
  });
  it("registers the configured Obsidian provider as a native Pi tool", async () => {
    const root = await TempDir.forTest("pi-notes-extension-");
    const vault = path.join(root, "vault");
    await mkdir(vault);
    const testHarness = harness({
      notes: { provider: "obsidian", vaultPath: vault },
    });

    await testHarness.startSession();

    expect(testHarness.tools).toHaveLength(1);
    expect(testHarness.tools[0].name).toBe("notes");
    await expect(
      testHarness.tools[0].execute("call", { action: "read" }, undefined, undefined, {
        cwd: "/repo",
      }),
    ).resolves.toMatchObject({ content: [{ text: expect.stringContaining("Top level") }] });
  });
});
