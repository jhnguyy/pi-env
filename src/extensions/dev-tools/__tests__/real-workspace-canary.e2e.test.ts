import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { registerDevTools } from "../index";
import { createLspDaemonFixture, type LspDaemonFixture } from "./e2e-fixture";
import type { LspClient } from "../client";
import type {
  DefinitionResult,
  HoverResult,
  LspResult,
  ReferencesResult,
  SymbolsResult,
} from "../protocol";

const repoRoot = process.cwd();
const analyzeFile = `${repoRoot}/src/extensions/analyze/index.ts`;
const sharedApiFile = `${repoRoot}/src/packages/pi/tool-rendering/tool-render.ts`;
const TEST_TIMEOUT_MS = 60_000;

function sourcePosition(file: string, text: string, symbol: string) {
  const lines = readFileSync(file, "utf8").split("\n");
  const line = lines.findIndex((value) => value.includes(text));
  if (line < 0 || !lines[line].includes(symbol))
    throw new Error(`Canary symbol not found: ${symbol}`);
  return { line: line + 1, character: lines[line].indexOf(symbol) + 1 };
}

function registeredTool(client: LspClient) {
  type Tool = Parameters<Parameters<typeof registerDevTools>[0]["registerTool"]>[0];
  const tools = new Map<string, Pick<Tool, "name" | "execute">>();
  registerDevTools(
    {
      registerTool: (tool) => {
        tools.set(tool.name, tool);
      },
      registerCommand: () => {},
      exec: async () => {
        throw new Error("Definition lookup must not run unrelated commands");
      },
    },
    client,
  );
  const tool = tools.get("dev-tools");
  if (!tool) throw new Error("Public dev-tools tool was not registered");
  return tool;
}

function expectSymbol(result: LspResult, name: string): void {
  expect(result.action).toBe("symbols");
  expect((result as SymbolsResult).items.map((item) => item.name)).toContain(name);
}

describe("real workspace semantic canary", () => {
  let fixture: LspDaemonFixture;
  beforeAll(async () => {
    fixture = createLspDaemonFixture();
    await fixture.start();
  }, 10_000);

  afterAll(async () => {
    await fixture?.cleanup();
  });

  it(
    "observes real-worktree semantic results eventually and document symbols after restart",
    async () => {
      const position = sourcePosition(analyzeFile, "  registerPublicTool,", "registerPublicTool");
      const target = sourcePosition(
        sharedApiFile,
        "export function registerPublicTool",
        "registerPublicTool",
      );
      const request = { action: "definition", path: analyzeFile, ...position };
      const publicResult = await fixture.withClient((client) =>
        registeredTool(client).execute("canary-definition", request, undefined, undefined, {
          cwd: repoRoot,
        } as never),
      );
      const definition = publicResult.details as DefinitionResult;
      expect(definition?.action).toBe("definition");
      expect(definition.locations).toMatchObject([
        { absolutePath: sharedApiFile, line: target.line },
      ]);
      expect(
        publicResult.content.some(
          (item) => item.type === "text" && item.text.includes("tool-render.ts"),
        ),
      ).toBe(true);

      const hoverResult = await fixture.callDaemon({
        action: "hover",
        path: analyzeFile,
        ...position,
      });
      expect(hoverResult.action).toBe("hover");
      expect((hoverResult as HoverResult).signature).toContain("registerPublicTool");

      await fixture.restartDaemon();
      await fixture.callDaemon({ action: "symbols", path: sharedApiFile });
      const workspaceSymbols = await fixture.callDaemon({
        action: "symbols",
        query: "registerPublicTool",
      });
      expectSymbol(workspaceSymbols, "registerPublicTool");
      const observation: { references?: ReferencesResult } = {};
      await expect
        .poll(
          async () => {
            const result = await fixture.callDaemon({
              action: "references",
              path: sharedApiFile,
              ...target,
            });
            expect(result.action).toBe("references");
            const references = result as ReferencesResult;
            observation.references = references;
            return [analyzeFile, sharedApiFile].every((file) =>
              references.items.some((item) => item.absolutePath === file),
            );
          },
          { timeout: 20_000, interval: 250 },
        )
        .toBe(true);
      const references = observation.references;
      if (!references) throw new Error("No reference result captured");
      expect(references.total).toBeGreaterThan(1);
      expect(references.items.some((item) => item.absolutePath === analyzeFile)).toBe(true);
      expect(references.items.some((item) => item.absolutePath === sharedApiFile)).toBe(true);

      await fixture.callDaemon({ action: "diagnostics", path: analyzeFile });

      await fixture.restartDaemon();
      const restartedSymbols = await fixture.callDaemon({ action: "symbols", path: analyzeFile });
      expectSymbol(restartedSymbols, "analyzeToolSchema");
    },
    TEST_TIMEOUT_MS,
  );
});
