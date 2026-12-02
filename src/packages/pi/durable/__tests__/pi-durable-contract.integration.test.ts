import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  createModels,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import {
  createRegistry,
  defineExtension,
  Harness,
  MemoryStorage,
  ToolResultEntry,
} from "@earendil-works/pi-durable";
import { Type } from "typebox";
import { expect, it, onTestFinished, vi } from "vitest";
import { toDurableTool } from "../pi-durable-contract";
import type { ToolContract } from "../../../tool-contract/tool-contract";

it("maps progress and preserves the structured error result", async () => {
  let release!: () => void;
  const complete = new Promise<void>((resolve) => {
    release = resolve;
  });
  const parameters = Type.Object({ value: Type.String() });
  const contract: ToolContract<
    { value: string },
    { cwd: string; omitted?: string },
    typeof parameters
  > = {
    name: "sample",
    label: "Sample",
    description: "Echo a value after reporting progress",
    parameters,
    async execute({ value }, { cwd, progress }) {
      progress?.("reading");
      await complete;
      return {
        content: [{ type: "text", text: value }],
        details: { cwd, omitted: undefined },
        isError: true,
      };
    },
  };
  const faux = fauxProvider();
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall("sample", { value: "result" }), { stopReason: "toolUse" }),
    fauxAssistantMessage("done"),
  ]);
  const models = createModels();
  models.setProvider(faux.provider);
  const registry = createRegistry();
  registry.install(
    defineExtension({ name: "sample", tools: [toDurableTool(contract, { replay: "safe" })] }),
  );
  const context = BACKGROUND_CONTEXT;
  const harness = await Harness.open(new MemoryStorage(), { models, registry }, context);
  onTestFinished(() => harness.close(context));
  const root = await harness.root(context, {
    agent: { cwd: "/host-workspace", model: { provider: "faux", modelId: "faux-1" } },
  });
  const watch = await root.watch(context);
  let live: unknown;
  try {
    watch.start(async (call) => {
      if (call.kind === "value") live = call.value.docs["pi.live"];
    });
    const submission = await root.submit({ type: "input", content: "Run the tool" }, context);
    await vi.waitFor(() =>
      expect(live).toMatchObject({
        tools: [{ name: "sample", status: "running", output: "reading" }],
      }),
    );
    release();
    expect(await submission.wait(context)).toMatchObject({ status: "done" });
    const { items } = await root.entries({}, 100, undefined, context);
    const result = items.find(ToolResultEntry.is)?.model?.[0];
    expect(result).toMatchObject({
      role: "toolResult",
      isError: true,
      content: [{ type: "text", text: "result" }],
    });
    expect(result?.role === "toolResult" && result.details).toStrictEqual({
      cwd: "/host-workspace",
    });
  } finally {
    release();
    await watch.stop();
  }
});
