import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import {
  defineDoc,
  defineEntry,
  type Conversation,
  type ConversationId,
  type EntryId,
  type Harness,
} from "@earendil-works/pi-durable";
import { Type, type Static } from "typebox";

const TASK_LIMIT = 16;
const PAGE_SIZE = 4;
const TEXT_LIMIT = 512;

export type SwarmWorkers = readonly [string, string, string, string];
export type SwarmTask = {
  id: string;
  title: string;
  dependsOn: readonly string[];
};

type Task = {
  id: string;
  title: string;
  dependsOn: string[];
  owner: string | null;
  evidence: string | null;
};
type Board = { workers: { id: string; inbox: ConversationId }[]; tasks: Task[] };
const Mail = defineEntry<{ from: string; text: string }>("pi-env.swarm-mail");

const BoardDoc = defineDoc<Board>({
  kind: "pi-env.swarm-prototype",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ workers: [], tasks: [] }),
  checkpointWhen: () => false,
});

const parameters = Type.Object(
  {
    action: Type.Enum(["tasks", "claim", "finish", "send", "inbox"], { type: "string" }),
    task: Type.Optional(Type.String({ description: "Task ID for claim or finish." })),
    evidence: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: TEXT_LIMIT,
        description: "Short artifact reference for finish.",
      }),
    ),
    to: Type.Optional(Type.String({ description: "Worker ID for send." })),
    text: Type.Optional(
      Type.String({
        minLength: 1,
        maxLength: TEXT_LIMIT,
        description: "Short finding or reference for send.",
      }),
    ),
    after: Type.Optional(
      Type.Integer({
        minimum: 0,
        maximum: Number.MAX_SAFE_INTEGER,
        description: "Previous inbox cursor; omit on first read.",
      }),
    ),
  },
  { additionalProperties: false },
);

type Params = Static<typeof parameters>;

function required(value: string | undefined, field: string): string {
  if (!value?.trim()) throw new Error(`${field} is required.`);
  return value;
}

function taskStatus(board: Board, task: Task) {
  if (task.evidence !== null) return "done";
  if (task.owner !== null) return "claimed";
  return task.dependsOn.every((id) =>
    board.tasks.some((entry) => entry.id === id && entry.evidence !== null),
  )
    ? "ready"
    : "blocked";
}

/** Seed the board and its storage-only inboxes together. */
export async function seedSwarm(
  hub: Conversation,
  workers: SwarmWorkers,
  tasks: readonly SwarmTask[],
): Promise<void> {
  const ids = new Set<string>();
  if (
    workers.length !== 4 ||
    new Set(workers).size !== 4 ||
    workers.some((id) => !id.trim() || id.length > 64)
  ) {
    throw new Error("A swarm needs four distinct worker IDs, each at most 64 characters.");
  }
  if (tasks.length === 0 || tasks.length > TASK_LIMIT)
    throw new Error(`Provide 1–${TASK_LIMIT} tasks.`);
  for (const { id, title, dependsOn } of tasks) {
    if (
      !id.trim() ||
      id.length > 64 ||
      ids.has(id) ||
      !title.trim() ||
      title.length > TEXT_LIMIT ||
      dependsOn.some((dep) => !ids.has(dep))
    ) {
      throw new Error(
        "Use unique task IDs, short titles and dependencies listed before their tasks.",
      );
    }
    ids.add(id);
  }
  await hub.commit(async (tx) => {
    const board = await tx.doc(BoardDoc, hub.id);
    if (board.workers.length) throw new Error("Swarm is already seeded.");
    for (const id of workers) {
      const inbox = await tx.createConversation({ ownership: { kind: "ownerless" } });
      board.workers.push({ id, inbox: inbox.id });
    }
    board.tasks = tasks.map(({ id, title, dependsOn }) => ({
      id,
      title,
      dependsOn: [...dependsOn],
      owner: null,
      evidence: null,
    }));
  }, BACKGROUND_CONTEXT);
}

/** Bind identity in the tool closure, not in model-supplied arguments. */
export async function createSwarmWorkerTool(harness: Harness, hub: Conversation, worker: string) {
  const snapshot = await harness.snapshot(BoardDoc, hub.id, BACKGROUND_CONTEXT);
  const ownInbox = snapshot?.workers.find(({ id }) => id === worker)?.inbox;
  if (!snapshot || ownInbox === undefined) throw new Error("Unknown swarm worker.");
  const peers = snapshot.workers;
  const loadInbox = async (id: ConversationId, context: typeof BACKGROUND_CONTEXT) => {
    const inbox = await harness.conversation(id, context);
    if (!inbox) throw new Error("Swarm inbox is missing.");
    return inbox;
  };

  const execute = async (callId: string, args: Params, signal?: AbortSignal) => {
    const context = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
    if (args.action === "tasks") {
      const board = await harness.snapshot(BoardDoc, hub.id, context);
      if (!board) throw new Error("Swarm board is missing.");
      return {
        peers: peers.filter(({ id }) => id !== worker).map(({ id }) => id),
        tasks: board.tasks.map((task) => ({
          id: task.id,
          title: task.title,
          owner: task.owner,
          evidence: task.evidence,
          status: taskStatus(board, task),
        })),
      };
    }
    if (args.action === "send") {
      const peer = peers.find(({ id }) => id === args.to && id !== worker);
      if (!peer) throw new Error("Send to another swarm worker.");
      const text = required(args.text, "text");
      const inbox = await loadInbox(peer.inbox, context);
      const sent = await inbox.submit(
        {
          type: "write",
          requestId: JSON.stringify([worker, callId]),
          entry: { kind: Mail.kind, data: { from: worker, text } },
        },
        context,
      );
      return { sent: sent.id };
    }
    if (args.action === "inbox") {
      const inbox = await loadInbox(ownInbox, context);
      const after = args.after ?? 0;
      // Durable scans include minEntryId. Allow one row for the cursor and one to detect more.
      const { items } = await inbox.entries(
        { order: "ascending", ...(after ? { minEntryId: after as EntryId } : {}) },
        PAGE_SIZE + 2,
        undefined,
        context,
      );
      const page = items.filter(Mail.is).filter((item) => item.id > after);
      const messages = page.slice(0, PAGE_SIZE).map(({ id, data }) => ({ id, ...data }));
      return { messages, next: messages.at(-1)?.id ?? after, more: page.length > PAGE_SIZE };
    }

    return hub.commit(async (tx) => {
      const board = await tx.doc(BoardDoc, hub.id);
      const taskId = required(args.task, "task");
      const task = board.tasks.find(({ id }) => id === taskId);
      if (!task) throw new Error("Unknown task.");
      if (args.action === "claim") {
        const status = taskStatus(board, task);
        if (status === "done" || status === "blocked") return { status };
        if (task.owner !== null && task.owner !== worker) return { status: "taken" };
        task.owner = worker;
        return { status: "claimed" };
      }
      const evidence = required(args.evidence, "evidence");
      if (task.owner !== worker) throw new Error("Only the claimant can finish the task.");
      if (task.evidence !== null && task.evidence !== evidence)
        throw new Error("Task already finished with different evidence.");
      task.evidence = evidence;
      return { status: "done" };
    }, context);
  };

  return {
    name: "swarm",
    label: "Swarm",
    description:
      "Use tasks to see the shared board and peer IDs. Claim a ready task before working; finish it with a short evidence reference. Send a short finding to a peer by worker ID; this does not prompt them. Read your own inbox when evidence would help, using the returned next cursor for later reads. An empty inbox is not a reason to poll.",
    parameters,
    async execute(callId, args, signal) {
      const details = await execute(callId, args, signal);
      return { content: [{ type: "text", text: JSON.stringify(details) }], details };
    },
  } satisfies ToolDefinition<typeof parameters>;
}
