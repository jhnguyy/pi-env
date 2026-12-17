import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { createRegistry, Harness, MemoryStorage } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Effect } from "effect";
import { expect, it, vi } from "vitest";
import { disposeSubagentRunSupervisor, getSubagentRunSupervisor } from "../control";
import { runResolvedSubagentEffect } from "../execute";
import { createSwarmWorkerTool, seedSwarm } from "../swarm-prototype";
import { testCleanup } from "./cleanup";

it("lets four native workers hand off evidence through a reopenable Durable board and private inboxes", async () => {
  const cleanup = testCleanup();
  const dir = await mkdtemp(join(tmpdir(), "native-durable-swarm-"));
  const agentDir = join(dir, "agent");
  const parent = SessionManager.inMemory(dir);
  const workers = ["parser", "launcher", "implementer", "verifier"] as const;
  cleanup(
    () => rm(dir, { recursive: true, force: true }),
    () => vi.unstubAllEnvs(),
  );
  const context = BACKGROUND_CONTEXT;
  const open = async () => {
    const storage = await openNodeSqliteStorage(join(dir, "swarm.sqlite"));
    return Harness.open(storage, { models: createModels(), registry: createRegistry() }, context);
  };
  let harness = await open();
  cleanup(
    () => disposeSubagentRunSupervisor(parent.getSessionId()),
    () => harness.close(context),
  );
  let hub = await harness.root(context);
  await seedSwarm(hub, workers, [
    { id: "discover", title: "Trace the legacy key", dependsOn: [] },
    { id: "implement", title: "Prepare the compatibility change", dependsOn: ["discover"] },
    { id: "verify", title: "Check both keys through the launcher", dependsOn: ["implement"] },
  ]);

  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
  await Promise.all(
    [agentDir, ...workers.map((worker) => join(dir, worker))].map((path) => mkdir(path)),
  );
  const providerPath = join(agentDir, "provider.mjs");
  await writeFile(
    providerPath,
    `import { fauxProvider, fauxAssistantMessage as answer, fauxToolCall as call } from ${JSON.stringify(import.meta.resolve("@earendil-works/pi-ai"))};
const invoke = (action, args = {}, id) => answer(call('swarm', {action, ...args}, id ? {id} : undefined), {stopReason:'toolUse'});
const value = (message) => JSON.parse(message.content[0].text);
export default function(pi) {
  const p = fauxProvider({provider:'durable-swarm-fixture'});
  pi.registerProvider(p.provider);
  pi.on('input', ({text: worker}) => {
    if (worker === 'parser' || worker === 'launcher') {
      p.setResponses([
        invoke('claim', {task:'discover'}),
        ({messages}) => value(messages.at(-1)).status === 'claimed'
          ? invoke('finish', {task:'discover', evidence:'config.ts:1'})
          : worker === 'launcher'
            ? invoke('send', {to:'implementer', text:'launcher.ts still emits old_key'}, 'launcher-mail')
            : answer('found another claimant'),
        ({ messages }) => worker === 'launcher' && value(messages.at(-1)).status === 'done'
          ? invoke('send', {to:'implementer', text:'launcher.ts still emits old_key'}, 'launcher-mail')
          : answer('discovery settled'),
        answer('discovery settled'),
      ]);
      return;
    }
    const [task, expects, evidence] = worker === 'implementer'
      ? ['implement', 'old_key', 'revision:rename']
      : ['verify', 'revision:rename', 'check:old-and-new'];
    p.setResponses([
      invoke('inbox'),
      ({messages}) => value(messages.at(-1)).messages.some(({text}) => text.includes(expects))
        ? invoke('claim', {task})
        : answer('missing peer evidence'),
      ({messages}) => value(messages.at(-1)).status === 'claimed'
        ? invoke('finish', {task, evidence})
        : answer('task was not ready'),
      worker === 'implementer'
        ? invoke('send', {to:'verifier', text:evidence})
        : answer('verified'),
      answer('handed off'),
    ]);
  });
}`,
  );
  await writeFile(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: { "durable-swarm-fixture": { apiKey: "synthetic-not-a-secret" } },
    }),
  );
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({
      extensions: [providerPath],
      defaultProvider: "durable-swarm-fixture",
      defaultModel: "faux-1",
    }),
  );

  type Worker = (typeof workers)[number];
  const bind = (worker: Worker) => createSwarmWorkerTool(harness, hub, worker);
  const run = async (worker: Worker) => {
    const tool = await bind(worker);
    const result = await Effect.runPromise(
      runResolvedSubagentEffect(
        {
          name: worker,
          task: worker,
          cwd: join(dir, worker),
          toolNames: [tool.name],
          customTools: [tool],
        },
        { cwd: dir, sessionManager: parent, isProjectTrusted: () => false },
      ),
    );
    expect(result.details.isError).toBe(false);
    const owner = [...getSubagentRunSupervisor(parent.getSessionId())!.children.values()].find(
      (child) => child.summary().name === worker,
    )!;
    const snapshot = owner.inspect();
    expect(snapshot.inputs).toHaveLength(1);
    expect(
      snapshot.messages
        .filter((message) => message.role === "toolResult")
        .every((message) => !message.isError),
    ).toBe(true);
    return snapshot;
  };

  const implementer = await bind("implementer");
  await expect(
    implementer.execute("before-discovery", { action: "claim", task: "implement" }, undefined),
  ).resolves.toMatchObject({ details: { status: "blocked" } });
  const discovery = await Promise.all([run("parser"), run("launcher")]);
  const claims = discovery.map(({ messages }) =>
    messages.find((message) => message.role === "toolResult"),
  );
  expect(claims).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ details: { status: "claimed" } }),
      expect.objectContaining({ details: { status: expect.stringMatching(/^(taken|done)$/) } }),
    ]),
  );

  await harness.close(context);
  harness = await open();
  hub = await harness.root(context);
  const recipient = await bind("implementer");
  const peek = () => recipient.execute("first-page", { action: "inbox" }, undefined);
  const page = (await peek()).details;
  expect(page).toMatchObject({
    messages: [{ from: "launcher", text: "launcher.ts still emits old_key" }],
    more: false,
  });
  const launcher = await bind("launcher");
  await launcher.execute(
    "launcher-mail",
    { action: "send", to: "implementer", text: "launcher.ts still emits old_key" },
    undefined,
  );
  expect((await peek()).details).toEqual(page);
  const verifier = await bind("verifier");
  await expect(verifier.execute("privacy", { action: "inbox" }, undefined)).resolves.toMatchObject({
    details: { messages: [] },
  });
  const { items } = await hub.commit((tx) => tx.scanConversations({}, 10), context);
  const mailboxes = items.filter(({ id }) => id !== hub.id);
  expect(mailboxes).toHaveLength(4);
  for (const { id } of mailboxes) {
    const mailbox = await harness.conversation(id, context);
    expect((await mailbox?.context(context))?.messages).toEqual([]);
  }

  expect((await run("implementer")).initialResult?.finalOutput).toBe("handed off");
  expect((await run("verifier")).initialResult?.finalOutput).toBe("verified");
  await expect(verifier.execute("board", { action: "tasks" }, undefined)).resolves.toMatchObject({
    details: {
      peers: ["parser", "launcher", "implementer"],
      tasks: [
        { id: "discover", status: "done" },
        { id: "implement", status: "done", owner: "implementer", evidence: "revision:rename" },
        { id: "verify", status: "done", owner: "verifier", evidence: "check:old-and-new" },
      ],
    },
  });
  await expect(
    launcher.execute(
      "overwrite",
      { action: "finish", task: "verify", evidence: "wrong" },
      undefined,
    ),
  ).rejects.toThrow("Only the claimant");
}, 30_000);

it("reads bounded recipient pages without consuming mail or missing messages sent after the tail", async () => {
  const context = BACKGROUND_CONTEXT;
  const harness = await Harness.open(
    new MemoryStorage(),
    { models: createModels(), registry: createRegistry() },
    context,
  );
  testCleanup()(() => harness.close(context));
  const hub = await harness.root(context);
  await seedSwarm(
    hub,
    ["parser", "launcher", "implementer", "verifier"],
    [{ id: "trace", title: "Trace the key", dependsOn: [] }],
  );
  await expect(createSwarmWorkerTool(harness, hub, "outsider")).rejects.toThrow(
    "Unknown swarm worker",
  );
  const sender = await createSwarmWorkerTool(harness, hub, "parser");
  const recipient = await createSwarmWorkerTool(harness, hub, "launcher");
  const send = (id: number) =>
    sender.execute(`send-${id}`, { action: "send", to: "launcher", text: `note ${id}` }, undefined);
  const peek = async (after?: number) => {
    const { details } = await recipient.execute("peek", { action: "inbox", after }, undefined);
    if (!("next" in details) || typeof details.next !== "number")
      throw new Error("Expected an inbox page");
    return details;
  };
  for (const id of [1, 2, 3, 4, 5]) await send(id);
  const first = await peek();
  expect(first).toMatchObject({
    more: true,
    messages: [1, 2, 3, 4].map((id) => ({ from: "parser", text: `note ${id}` })),
  });
  expect(await peek()).toEqual(first);
  const next = await peek(first.next);
  expect(next).toMatchObject({ more: false, messages: [{ text: "note 5" }] });
  expect(await peek(next.next)).toEqual({ more: false, messages: [], next: next.next });
  await send(6);
  expect(await peek(next.next)).toMatchObject({ more: false, messages: [{ text: "note 6" }] });
});
