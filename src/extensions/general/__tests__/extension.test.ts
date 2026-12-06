import type {
  AgentSettledEvent,
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { afterEach, describe, expect, it, vi } from "vitest";
import agentNotificationExtension from "../index";
import * as AgentTools from "../../../packages/pi/tool-adapter/agent-tools";

type SettledHandler = (event: AgentSettledEvent, context: ExtensionContext) => unknown;

function settledHandler(): SettledHandler {
  let handler: SettledHandler | undefined;
  const pi = {
    getSettings: () => ({}),
    getSessionName: () => undefined,
    exec: vi.fn<ExtensionAPI["exec"]>(),
    registerToolRenderer() {},
    on(event: string, candidate: unknown) {
      if (event === AgentTools.PiEvent.AgentSettled) handler = candidate as SettledHandler;
      return () => {};
    },
  };

  agentNotificationExtension(pi);
  expect(handler).toBeTypeOf("function");
  return handler!;
}

function context(mode: ExtensionContext["mode"], hasUI: boolean): ExtensionContext {
  return { mode, hasUI } as ExtensionContext;
}

function emittedBytes(write: ReturnType<typeof vi.spyOn>): number[] {
  return write.mock.calls.flatMap(([chunk]: unknown[]) => [...Buffer.from(String(chunk))]);
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("agent notification extension", () => {
  it("emits one terminal bell for each settled TUI run", () => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const handler = settledHandler();

    expect(emittedBytes(write)).toEqual([]);
    handler({ type: AgentTools.PiEvent.AgentSettled, aborted: false }, context("tui", true));
    expect(emittedBytes(write)).toEqual([0x07]);
    handler({ type: AgentTools.PiEvent.AgentSettled, aborted: true }, context("tui", true));
    expect(emittedBytes(write)).toEqual([0x07, 0x07]);
  });

  it.each([
    ["rpc", true],
    ["json", false],
    ["print", false],
  ] as const)("does not emit a terminal bell in %s mode", (mode, hasUI) => {
    const write = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const handler = settledHandler();

    handler({ type: AgentTools.PiEvent.AgentSettled, aborted: false }, context(mode, hasUI));

    expect(emittedBytes(write)).toEqual([]);
  });
});
