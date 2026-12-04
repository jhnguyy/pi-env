import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { Type } from "typebox";
import { registerContractTool } from "../register-contract-tool";
import { defineToolContract, type ToolContract } from "../../../tool-contract/tool-contract";

it("does not start a contract invocation that is already aborted", async () => {
  const controller = new AbortController();
  controller.abort(new Error("cancelled before admission"));
  let started = false;
  const contract = defineToolContract({
    name: "sample",
    label: "Sample",
    description: "Sample contract",
    parameters: Type.Object({}),
    async execute() {
      started = true;
      return { content: [], details: undefined };
    },
  });

  await expect(contract.execute({}, { cwd: "/workspace", signal: controller.signal })).rejects.toBe(
    controller.signal.reason,
  );
  expect(started).toBe(false);
});

// Isolated adapter check: the same domain contract receives each native invocation's
// cwd, signal and progress callback. Native execution is covered by SDK integration.
it("forwards native context, per-invocation results, and compact progress", async () => {
  const seen: Array<{ cwd: string; signal?: AbortSignal }> = [];
  const updates: unknown[] = [];
  const contract: ToolContract<{ value: string }, { cwd: string }> = {
    name: "sample",
    label: "Sample",
    description: "Sample native contract",
    parameters: Type.Object({ value: Type.String() }),
    async execute(params, context) {
      seen.push({ cwd: context.cwd, signal: context.signal });
      context.progress?.(context.cwd);
      return { content: [{ type: "text", text: params.value }], details: { cwd: context.cwd } };
    },
  };
  const registerTool = vi.fn<(tool: ToolDefinition) => void>();
  registerContractTool(
    { registerTool },
    { contract, piOptions: { renderCall: vi.fn(), renderResult: vi.fn() } },
  );
  const [[tool]] = registerTool.mock.calls;
  const signal = new AbortController().signal;
  const first = await tool.execute(
    "one",
    { value: "a" },
    signal,
    (update) => updates.push(update),
    {
      cwd: "/one",
    } as any,
  );
  const second = await tool.execute("two", { value: "b" }, undefined, undefined, {
    cwd: "/two",
  } as any);
  expect([first, second]).toEqual([
    { content: [{ type: "text", text: "a" }], details: { cwd: "/one" } },
    { content: [{ type: "text", text: "b" }], details: { cwd: "/two" } },
  ]);
  expect(seen).toEqual([
    { cwd: "/one", signal },
    { cwd: "/two", signal: undefined },
  ]);
  expect(updates).toEqual([
    { content: [{ type: "text", text: "/one" }], details: { phase: "/one" } },
  ]);
});
