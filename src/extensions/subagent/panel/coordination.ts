import type { Context } from "@earendil-works/chord/context";
import {
  defineDoc,
  defineEntry,
  type Conversation,
  type ConversationId,
  type EntryId,
  type Harness,
} from "@earendil-works/pi-durable";

const TASK_LIMIT = 16;
const PAGE_SIZE = 4;
export const NOTE_LIMIT = 512;

export type PanelMembers = readonly [string, string, string, string];
export type TaskBrief = { id: string; title: string; dependsOn: readonly string[] };
type Task = {
  id: string;
  title: string;
  dependsOn: string[];
  owner: string | null;
  evidence: string | null;
};
type Board = { members: { id: string; inbox: ConversationId }[]; tasks: Task[] };

const Mail = defineEntry<{ from: string; text: string }>("pi-env.panel-mail");
const BoardDoc = defineDoc<Board>({
  kind: "pi-env.panel-board",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ members: [], tasks: [] }),
  checkpointWhen: () => false,
});

function status(board: Board, task: Task) {
  if (task.evidence !== null) return "done";
  if (task.owner !== null) return "claimed";
  return task.dependsOn.every((id) =>
    board.tasks.some((entry) => entry.id === id && entry.evidence !== null),
  )
    ? "ready"
    : "blocked";
}

function summarize(board: Board) {
  return board.tasks.map((task) => ({
    id: task.id,
    title: task.title,
    owner: task.owner,
    evidence: task.evidence,
    status: status(board, task),
  }));
}

/** Seed the board and its storage-only inboxes together. */
export async function seedPanel(
  hub: Conversation,
  members: PanelMembers,
  tasks: readonly TaskBrief[],
  context: Context,
): Promise<void> {
  if (
    members.length !== 4 ||
    new Set(members).size !== 4 ||
    members.some((id) => !id.trim() || id.length > 64)
  ) {
    throw new Error("A panel needs four distinct member IDs, each at most 64 characters.");
  }
  if (tasks.length === 0 || tasks.length > TASK_LIMIT)
    throw new Error(`Provide 1–${TASK_LIMIT} tasks.`);
  const ids = new Set<string>();
  for (const { id, title, dependsOn } of tasks) {
    if (
      !id.trim() ||
      id.length > 64 ||
      ids.has(id) ||
      !title.trim() ||
      title.length > NOTE_LIMIT ||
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
    if (board.members.length) throw new Error("Panel is already seeded.");
    for (const id of members) {
      const inbox = await tx.createConversation({ ownership: { kind: "ownerless" } });
      board.members.push({ id, inbox: inbox.id });
    }
    board.tasks = tasks.map(({ id, title, dependsOn }) => ({
      id,
      title,
      dependsOn: [...dependsOn],
      owner: null,
      evidence: null,
    }));
  }, context);
}

function checkedNote(note: string): string {
  if (!note.trim() || note.length > NOTE_LIMIT)
    throw new Error(`Use a note of 1–${NOTE_LIMIT} characters.`);
  return note;
}

export async function openPanel(harness: Harness, hubId: ConversationId, context: Context) {
  async function conversation(id: ConversationId, ctx: Context) {
    const handle = await harness.conversation(id, ctx);
    if (!handle) throw new Error("Panel conversation is missing.");
    return handle;
  }
  const hub = await conversation(hubId, context);
  async function readBoard(ctx: Context) {
    const board = await harness.snapshot(BoardDoc, hubId, ctx);
    if (!board?.members.length) throw new Error("Panel is not seeded.");
    return board;
  }
  const { members } = await readBoard(context);

  function updateTask<T>(taskId: string, change: (board: Board, task: Task) => T, ctx: Context) {
    return hub.commit(async (tx) => {
      const board = await tx.doc(BoardDoc, hubId);
      const task = board.tasks.find(({ id }) => id === taskId);
      if (!task) throw new Error("Unknown task.");
      return change(board, task);
    }, ctx);
  }

  return {
    async view(ctx: Context) {
      return { members: members.map(({ id }) => id), tasks: summarize(await readBoard(ctx)) };
    },
    member(id: string) {
      const self = members.find((member) => member.id === id);
      if (!self) throw new Error("Unknown panel member.");
      const peers = members.filter((member) => member.id !== id);
      return {
        async tasks(ctx: Context) {
          return { peers: peers.map((peer) => peer.id), tasks: summarize(await readBoard(ctx)) };
        },
        claim(taskId: string, ctx: Context) {
          return updateTask(
            taskId,
            (board, task) => {
              const current = status(board, task);
              if (current === "done" || current === "blocked") return { status: current };
              if (task.owner !== null && task.owner !== id) return { status: "taken" } as const;
              task.owner = id;
              return { status: "claimed" } as const;
            },
            ctx,
          );
        },
        finish(taskId: string, evidence: string, ctx: Context) {
          checkedNote(evidence);
          return updateTask(
            taskId,
            (_board, task) => {
              if (task.owner !== id) throw new Error("Only the claimant can finish the task.");
              if (task.evidence !== null && task.evidence !== evidence)
                throw new Error("Task already finished with different evidence.");
              task.evidence = evidence;
              return { status: "done" } as const;
            },
            ctx,
          );
        },
        async send(to: string, note: string, requestId: string, ctx: Context) {
          const peer = peers.find((member) => member.id === to);
          if (!peer) throw new Error("Send to another panel member.");
          const inbox = await conversation(peer.inbox, ctx);
          const sent = await inbox.submit(
            {
              type: "write",
              requestId: JSON.stringify([id, requestId]),
              entry: { kind: Mail.kind, data: { from: id, text: checkedNote(note) } },
            },
            ctx,
          );
          return { sent: sent.id };
        },
        async inbox(after: number, ctx: Context) {
          if (!Number.isSafeInteger(after) || after < 0) throw new Error("Invalid inbox cursor.");
          const inbox = await conversation(self.inbox, ctx);
          // Durable's lower bound is inclusive. Allow one row for the cursor and one to detect more.
          const { items } = await inbox.entries(
            { order: "ascending", ...(after ? { minEntryId: after as EntryId } : {}) },
            PAGE_SIZE + 2,
            undefined,
            ctx,
          );
          const page = items.filter(Mail.is).filter((item) => item.id > after);
          const messages = page
            .slice(0, PAGE_SIZE)
            .map(({ id: entryId, data }) => ({ id: entryId, ...data }));
          return { messages, next: messages.at(-1)?.id ?? after, more: page.length > PAGE_SIZE };
        },
      };
    },
  };
}

export type PanelMember = ReturnType<Awaited<ReturnType<typeof openPanel>>["member"]>;
