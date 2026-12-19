import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as TempDir from "../../../packages/test-support/temp-dir";
import { expect, it } from "vitest";
import { fauxProvider, fauxToolCall, fauxAssistantMessage } from "@earendil-works/pi-ai";
import {
  createAgentSessionServices,
  createAgentSessionFromServices,
  SessionManager,
  SettingsManager,
  type AgentSession,
} from "@earendil-works/pi-coding-agent";
import notesExtension from "../index";
import * as ChildContext from "../../../packages/pi/child-context/child-context";
import reviewExtension from "../../review/index";

// Only inference is scripted. Resource loading, native tool dispatch, session files, and vaults
// are real. The native provider extension is loaded separately for each owner.
it("keeps simultaneous native owners' configured vaults independent through shutdown", async () => {
  const root = await TempDir.forTest("native-notes-owners-");
  const sessions: AgentSession[] = [];
  const closed = new Set<AgentSession>();
  const close = async (session: AgentSession) => {
    if (closed.has(session)) return;
    const failures: unknown[] = [];
    try {
      await session.abort();
    } catch (error) {
      failures.push(error);
    }
    try {
      await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
    } catch (error) {
      failures.push(error);
    }
    try {
      session.dispose();
    } catch (error) {
      failures.push(error);
    }
    if (failures.length) throw new AggregateError(failures, "Notes session cleanup failed");
    closed.add(session);
  };
  const failures: unknown[] = [];
  try {
    const create = async (name: string) => {
      const cwd = join(root, name);
      const agentDir = join(cwd, "agent");
      const vault = join(cwd, "vault");
      await mkdir(agentDir, { recursive: true });
      await mkdir(vault);
      await writeFile(join(vault, "identity.md"), name);
      await writeFile(
        join(agentDir, "settings.json"),
        JSON.stringify({
          notes: { provider: "obsidian" },
        }),
      );
      await mkdir(join(cwd, ".pi"));
      await writeFile(
        join(cwd, ".pi", "settings.json"),
        JSON.stringify({
          notes: { vaultPath: vault },
        }),
      );
      const provider = fauxProvider({ provider: `notes-${name}` });
      const services = await ChildContext.withChildContext({ cwd, agentDir }, () =>
        createAgentSessionServices({
          cwd,
          agentDir,
          settingsManager: SettingsManager.create(cwd, agentDir, { projectTrusted: true }),
          resourceLoaderOptions: {
            extensionFactories: [
              {
                name: "test-provider",
                factory: (pi) => {
                  pi.registerProvider(provider.provider);
                },
              },
              {
                name: "notes",
                factory: notesExtension,
              },
              { name: "review", factory: reviewExtension },
            ],
          },
        }),
      );
      expect(ChildContext.getChildContext()).toBeUndefined();
      expect(services.diagnostics.filter((item) => item.type === "error")).toEqual([]);
      const { session, extensionsResult } = await createAgentSessionFromServices({
        services,
        model: provider.getModel(),
        sessionManager: SessionManager.create(cwd, join(cwd, "sessions")),
        tools: ["notes"],
      });
      sessions.push(session);
      expect(extensionsResult.errors).toEqual([]);
      const review = extensionsResult.extensions.find((extension) =>
        extension.path.includes("review"),
      );
      expect(review?.handlers.size).toBe(0);
      expect(review?.tools.size).toBe(0);
      expect(review?.commands.size).toBe(0);
      await session.bindExtensions({ mode: "print" });
      return { session, provider };
    };
    const [first, second] = await Promise.all([create("first"), create("second")]);
    const read = async ({ session, provider }: Awaited<ReturnType<typeof create>>) => {
      const start = session.messages.length;
      provider.setResponses([
        fauxAssistantMessage(fauxToolCall("notes", { action: "read", path: "identity.md" }), {
          stopReason: "toolUse",
        }),
        fauxAssistantMessage("read complete"),
      ]);
      await session.prompt("Read identity.md using notes.");
      await session.waitForIdle();
      const result = session.messages.slice(start).find((message) => message.role === "toolResult");
      expect(result).toMatchObject({ isError: false });
      return result;
    };
    expect(await read(first)).toMatchObject({
      content: [{ text: expect.stringContaining("first") }],
    });
    expect(await read(second)).toMatchObject({
      content: [{ text: expect.stringContaining("second") }],
    });
    await close(first.session);
    expect(await read(second)).toMatchObject({
      content: [{ text: expect.stringContaining("second") }],
    });
    for (const { session } of [first, second]) {
      const reopened = SessionManager.open(session.sessionManager.getSessionFile()!);
      expect(reopened.buildSessionContext().messages).toEqual(session.messages);
    }
  } catch (error) {
    failures.push(error);
  } finally {
    for (const session of sessions) {
      try {
        await close(session);
      } catch (error) {
        failures.push(error);
      }
    }
  }
  if (failures.length) throw new AggregateError(failures, "Native notes owner scenario failed");
});

it("ignores untrusted project notes settings during native session startup", async () => {
  const root = await TempDir.forTest("native-notes-untrusted-");
  const agentDir = join(root, "agent");
  const vault = join(root, "vault");
  await mkdir(agentDir, { recursive: true });
  await mkdir(vault);
  await mkdir(join(root, ".pi"));
  await writeFile(
    join(root, ".pi", "settings.json"),
    JSON.stringify({ notes: { provider: "obsidian", vaultPath: vault } }),
  );
  const provider = fauxProvider({ provider: "notes-untrusted" });
  const services = await createAgentSessionServices({
    cwd: root,
    agentDir,
    settingsManager: SettingsManager.create(root, agentDir, { projectTrusted: false }),
    resourceLoaderOptions: {
      extensionFactories: [
        { name: "test-provider", factory: (pi) => pi.registerProvider(provider.provider) },
        { name: "notes", factory: notesExtension },
      ],
    },
  });
  const { session } = await createAgentSessionFromServices({
    services,
    model: provider.getModel(),
    sessionManager: SessionManager.inMemory(root),
  });
  try {
    await session.bindExtensions({ mode: "print" });
    expect(session.getAllTools().some((tool) => tool.name === "notes")).toBe(false);
  } finally {
    await session.extensionRunner?.emit({ type: "session_shutdown", reason: "quit" });
    session.dispose();
  }
});
