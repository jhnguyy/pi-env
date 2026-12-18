import { withAbortSignal, type Context } from "@earendil-works/chord/context";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { NOTE_LIMIT, type PanelMember } from "./coordination";

const note = (description: string) =>
  Type.String({ minLength: 1, maxLength: NOTE_LIMIT, description });
const cursor = Type.Integer({
  minimum: 0,
  maximum: Number.MAX_SAFE_INTEGER,
  description: "Previous inbox cursor; omit on the first read.",
});
const parameters = Type.Object(
  {
    action: Type.Enum(["tasks", "claim", "finish", "send", "inbox"], { type: "string" }),
    task: Type.Optional(Type.String({ description: "Task ID for claim or finish." })),
    evidence: Type.Optional(note("Short artifact reference for finish.")),
    to: Type.Optional(Type.String({ description: "Peer ID for send." })),
    text: Type.Optional(note("Short finding or reference for send.")),
    after: Type.Optional(cursor),
  },
  { additionalProperties: false },
);

const status = Type.Enum(["ready", "blocked", "claimed", "taken", "done"], { type: "string" });
const optionalText = Type.Union([Type.String(), Type.Null()]);
const outputSchema = Type.Union([
  Type.Object({
    peers: Type.Array(Type.String()),
    tasks: Type.Array(
      Type.Object({
        id: Type.String(),
        title: Type.String(),
        owner: optionalText,
        evidence: optionalText,
        status,
      }),
    ),
  }),
  Type.Object({ status }),
  Type.Object({ sent: Type.Integer() }),
  Type.Object({
    messages: Type.Array(
      Type.Object({ id: Type.Integer(), from: Type.String(), text: Type.String() }),
    ),
    next: cursor,
    more: Type.Boolean(),
  }),
]);

function required(value: string | undefined, field: string): string {
  if (!value?.trim()) throw new Error(`${field} is required.`);
  return value;
}

export function panelWorkerTool(member: PanelMember, context: Context) {
  return {
    name: "panel",
    label: "Panel",
    description:
      "Use tasks to see the shared board and peer IDs. Claim a ready task before working; finish it with a short evidence reference. Send a short finding to a peer by ID; this does not prompt them. Read your own inbox when evidence would help, using the returned next cursor for later reads. An empty inbox is not a reason to poll.",
    parameters,
    outputSchema,
    async execute(callId, args, signal) {
      const ctx = signal ? withAbortSignal(signal, context) : context;
      const read = () => {
        switch (args.action) {
          case "tasks":
            return member.tasks(ctx);
          case "claim":
            return member.claim(required(args.task, "task"), ctx);
          case "finish":
            return member.finish(
              required(args.task, "task"),
              required(args.evidence, "evidence"),
              ctx,
            );
          case "send":
            return member.send(required(args.to, "to"), required(args.text, "text"), callId, ctx);
          case "inbox":
            return member.inbox(args.after ?? 0, ctx);
        }
      };
      const value = await read();
      return {
        content: [{ type: "text", text: JSON.stringify(value) }],
        details: value,
        structuredContent: value,
      };
    },
  } satisfies ToolDefinition<typeof parameters>;
}
