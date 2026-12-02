import { existsSync } from "node:fs";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import {
  createAssistantMessageEventStream,
  createProvider,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
  type AssistantMessage,
  type StreamFunction,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";

async function gate(name: string, signal: AbortSignal | undefined): Promise<void> {
  const path = join(process.cwd(), name);
  while (!existsSync(path)) await setTimeout(20, undefined, { signal });
}

const streamAnswer: StreamFunction<string> = (model, _context, options) => {
  const stream = createAssistantMessageEventStream();
  const partial: AssistantMessage = {
    ...fauxAssistantMessage(""),
    model: model.id,
    provider: model.provider,
    api: model.api,
    content: [],
    stopReason: "pending",
  };
  let text = "";
  const push = (lines: string[]) => {
    const delta = (text ? "\n\n" : "") + lines.join("\n\n");
    text += delta;
    partial.content = [{ type: "text", text }];
    stream.push({ type: "text_delta", contentIndex: 0, delta, partial: { ...partial } });
  };
  void (async () => {
    try {
      stream.push({ type: "start", partial: { ...partial } });
      partial.content = [{ type: "text", text: "" }];
      stream.push({ type: "text_start", contentIndex: 0, partial: { ...partial } });
      push(["Answer begins.", "Pause at this line."]);
      await gate("fill-room", options?.signal);
      push(["Below the pause.", "Still room below."]);
      await gate("overflow-room", options?.signal);
      push(Array.from({ length: 24 }, (_, i) => `Answer detail ${i + 1}.`));
      await gate("settle-answer", options?.signal);
      push(["Final answer line."]);
      stream.push({ type: "text_end", contentIndex: 0, content: text, partial: { ...partial } });
      const message = { ...partial, stopReason: "stop" } as const;
      stream.push({ type: "done", reason: "stop", message });
    } catch (error) {
      const reason = options?.signal?.aborted ? "aborted" : "error";
      stream.push({
        type: "error",
        reason,
        error: { ...partial, stopReason: reason, errorMessage: String(error) },
      });
    } finally {
      stream.end();
    }
  })();
  return stream;
};

export default function viewportFixture(pi: ExtensionAPI): void {
  const faux = fauxProvider({ provider: "viewport-fixture", models: [{ id: "preview" }] });
  const tools = ["viewport_scan", "viewport_validate"];
  faux.setResponses(
    tools.map((name) => fauxAssistantMessage(fauxToolCall(name, {}), { stopReason: "toolUse" })),
  );
  const stream: StreamFunction<string> = (model, context, options) =>
    faux.getPendingResponseCount()
      ? faux.provider.streamSimple(model, context, options)
      : streamAnswer(model, context, options);
  pi.registerProvider(
    createProvider({
      id: faux.provider.id,
      auth: faux.provider.auth,
      models: faux.models,
      api: { stream, streamSimple: stream },
    }),
  );

  pi.on("agent_end", (_event, ctx) => ctx.ui.setStatus("viewport-fixture", "Fixture settled"));

  for (const name of tools) {
    pi.registerTool({
      name,
      label: name,
      description: "Emit gated synthetic tool output.",
      parameters: Type.Object({}),
      async execute(_id, _args, signal, onUpdate) {
        const emit = (text: string) =>
          onUpdate?.({ content: [{ type: "text", text }], details: undefined });
        if (name === "viewport_scan") {
          emit("Scan line 1.");
          await gate("fill-scan", signal);
          emit(Array.from({ length: 24 }, (_, i) => `Scan line ${i + 1}.`).join("\n"));
        } else {
          await gate("show-validation", signal);
          emit("Validate-only live output.");
        }
        await gate(`finish-${name}`, signal);
        return { content: [{ type: "text", text: `Settled ${name}.` }], details: undefined };
      },
    });
  }
}
