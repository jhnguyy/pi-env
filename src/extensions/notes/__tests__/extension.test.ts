import { mkdir } from "node:fs/promises";
import path from "node:path";
import * as TempDir from "../../../packages/test-support/temp-dir";
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it } from "vitest";

import { activateNotesExtension, NotesProviderEvent } from "../index";
import type { NotesProvider } from "../domain";
import { resolveNotesProvider } from "../provider-registry";
import * as AgentTools from "../../../packages/pi/tool-adapter/agent-tools";
import type { SettingsEnv } from "../../../packages/pi/settings/settings";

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

function settingsEnv(document: unknown): SettingsEnv {
  return {
    globalSettingsPath: () => "/global/settings.json",
    projectSettingsPath: () => "/repo/.pi/settings.json",
    readFile: (filePath) => {
      if (filePath === "/global/settings.json") return JSON.stringify(document);
      throw Object.assign(new Error("missing"), { code: "ENOENT" });
    },
  };
}

function harness() {
  const tools: any[] = [];
  const sessionHandlers: Array<(event: unknown, ctx: ExtensionContext) => void> = [];
  const shutdownHandlers: Array<(event: unknown, ctx: ExtensionContext) => void> = [];
  const eventHandlers = new Map<string, Array<(payload: unknown) => void>>();
  const testHarness = {
    tools,
    pi: {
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
      on(event: string, handler: (event: unknown, ctx: ExtensionContext) => void) {
        if (event === AgentTools.PiEvent.SessionStart) sessionHandlers.push(handler);
        if (event === AgentTools.PiEvent.SessionShutdown) shutdownHandlers.push(handler);
      },
    },
    startSession() {
      for (const handler of sessionHandlers) {
        handler({ type: AgentTools.PiEvent.SessionStart, reason: "startup" }, {
          cwd: "/repo",
        } as ExtensionContext);
      }
    },
    shutdownSession() {
      for (const handler of shutdownHandlers) {
        handler({ type: AgentTools.PiEvent.SessionShutdown, reason: "reload" }, {
          cwd: "/repo",
        } as ExtensionContext);
      }
    },
  };
  shutdowns.push(() => testHarness.shutdownSession());
  return testHarness;
}

function externalProvider(id: string, indexText: string): NotesProvider {
  return {
    id,
    index: async () => ({ text: indexText }),
    list: async () => ({ entries: [] }),
    read: async (notePath) => ({ path: notePath, content: "", revision: "revision" }),
    search: async () => [],
    write: async (request) => ({ path: request.path, revision: "next" }),
    delete: async (request) => ({ path: request.path }),
  };
}

describe("notes extension", () => {
  it("does not register a tool without notes settings", async () => {
    const testHarness = harness();

    await activateNotesExtension(testHarness.pi as any, "/repo", settingsEnv({}));

    expect(testHarness.tools).toEqual([]);
  });

  it("resolves an external provider registered after activation", async () => {
    const testHarness = harness();
    await activateNotesExtension(
      testHarness.pi as any,
      "/repo",
      settingsEnv({ notes: { provider: "notes-assistant" } }),
    );
    const tool = testHarness.tools[0];
    await expect(
      tool.execute("call", { action: "list" }, undefined, undefined, { cwd: "/repo" }),
    ).rejects.toThrow("not registered");
    const external: NotesProvider = {
      id: "notes-assistant",
      index: async () => ({ text: "Remote store conventions" }),
      list: async () => [{ path: "remote/notes.md" }],
      read: async (notePath) => ({ path: notePath, content: "", revision: "revision" }),
      search: async () => [],
      resolve: async () => ({ path: "today.md", content: "", revision: "revision" }),
      write: async (request) => ({ path: request.path, revision: "next" }),
      delete: async (request) => ({ path: request.path }),
    };
    testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: external });
    await expect(
      tool.execute("call", { action: "list" }, undefined, undefined, { cwd: "/repo" }),
    ).resolves.toMatchObject({
      details: { notes: [{ path: "remote/notes.md" }] },
    });
  });

  it("discovers a provider registered through the discovery event", async () => {
    const testHarness = harness();
    const external: NotesProvider = {
      id: "notes-assistant",
      index: async () => ({ text: "Remote store conventions" }),
      list: async () => ({ entries: [] }),
      read: async (notePath) => ({ path: notePath, content: "", revision: "revision" }),
      search: async () => [],
      write: async (request) => ({ path: request.path, revision: "next" }),
      delete: async (request) => ({ path: request.path }),
    };
    testHarness.pi.events.on(NotesProviderEvent.Discover, () => {
      testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: external });
    });

    await activateNotesExtension(
      testHarness.pi as any,
      "/repo",
      settingsEnv({ notes: { provider: "notes-assistant" } }),
    );

    await expect(
      testHarness.tools[0].execute("call", { action: "index" }, undefined, undefined, {
        cwd: "/repo",
      }),
    ).resolves.toMatchObject({
      content: [{ text: "Remote store conventions" }],
    });
  });
  it("reads vault declarations only when an operation needs one", async () => {
    const testHarness = harness();
    const reads: string[] = [];
    const external: NotesProvider = {
      ...externalProvider("notes-assistant", "Vault index"),
      async read(notePath) {
        reads.push(notePath);
        const content =
          notePath === "_meta/capabilities.md"
            ? '```json\n{"version":1,"folders":{}}\n```'
            : "Note";
        return { path: notePath, content, revision: "revision" };
      },
    };
    testHarness.pi.events.on(NotesProviderEvent.Discover, () => {
      testHarness.pi.events.emit(NotesProviderEvent.Register, { provider: external });
    });
    await activateNotesExtension(
      testHarness.pi as any,
      "/repo",
      settingsEnv({ notes: { provider: "notes-assistant" } }),
    );
    testHarness.startSession();
    expect(reads).toEqual([]);

    const tool = testHarness.tools[0];
    await tool.execute("call", { action: "read", path: "identity.md" }, undefined, undefined, {
      cwd: "/repo",
    });
    expect(reads).toEqual(["identity.md"]);

    await expect(
      tool.execute("call", { action: "capabilities", folder: "worklog" }, undefined, undefined, {
        cwd: "/repo",
      }),
    ).rejects.toThrow("does not declare folder worklog");
    expect(reads).toEqual(["identity.md", "_meta/capabilities.md"]);
  });

  it("replaces reloaded event providers and removes the bridge on shutdown", async () => {
    const testHarness = harness();
    await activateNotesExtension(
      testHarness.pi as any,
      "/repo",
      settingsEnv({ notes: { provider: "notes-assistant" } }),
    );
    const first = externalProvider("notes-assistant", "first");
    const second = externalProvider("notes-assistant", "second");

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
    const testHarness = harness();

    await activateNotesExtension(
      testHarness.pi as any,
      "/repo",
      settingsEnv({
        notes: { provider: "obsidian", vaultPath: vault },
      }),
    );
    testHarness.startSession();

    expect(testHarness.tools).toHaveLength(1);
    expect(testHarness.tools[0].name).toBe("notes");
    await expect(
      testHarness.tools[0].execute("call", { action: "index" }, undefined, undefined, {
        cwd: "/repo",
      }),
    ).resolves.toMatchObject({
      content: [{ text: expect.stringContaining("provider:obsidian") }],
    });
  });
});
