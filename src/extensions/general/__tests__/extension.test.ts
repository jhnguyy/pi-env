import type { AgentSettledEvent, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import agentNotificationExtension from "../index";
import * as AgentTools from "../../../packages/pi/tool-adapter/agent-tools";
import * as TempDir from "../../../packages/test-support/temp-dir";

type SettledHandler = (event: AgentSettledEvent, context: ExtensionContext) => unknown;

function settledHandler(): SettledHandler {
  let handler: SettledHandler | undefined;
  const pi = {
    getSettings: () => ({}),
    registerToolRenderer() {},
    on(event: string, candidate: unknown) {
      if (event === AgentTools.PiEvent.AgentSettled) handler = candidate as SettledHandler;
      return () => {};
    },
  };

  // Keep the 1Password broker out of the test process and away from personal settings.
  const agentDir = TempDir.forTestSync("pi-env-general-");
  writeFileSync(
    join(agentDir, "settings.json"),
    JSON.stringify({ general: { onePasswordBroker: false } }),
  );
  vi.stubEnv("PI_CODING_AGENT_DIR", agentDir);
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
  vi.unstubAllEnvs();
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
