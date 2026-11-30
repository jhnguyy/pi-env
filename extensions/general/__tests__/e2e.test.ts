import "../../__tests__/tui-setup";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createAgentSession,
  createCodemodeExtension,
  DefaultResourceLoader,
  ModelRuntime,
  SessionManager,
  SettingsManager,
  ToolExecutionComponent,
  type AgentSession,
  type ExtensionUIContext,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai";
import { stripTerminalSequences, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { expect, it, onTestFinished, vi } from "vitest";
import { componentText } from "../../__tests__/rendering";

const width = 80;
const fixtureName = "fixture_stream";
const liveText = "synthetic live snapshot";

function observeRows(session: AgentSession, cwd: string) {
  const rows = new Map<string, ToolExecutionComponent>();
  const previews: string[] = [];
  // Feed actual SDK events into Pi's row component, as the interactive TUI does.
  const ui = { requestRender() {} } as TUI;
  const unsubscribe = session.subscribe((event) => {
    if (event.type === "tool_execution_start" && !event.parentToolCallId) {
      const renderers = session.extensionRunner.resolveToolRenderers(event.toolName, () =>
        session.getToolDefinition(event.toolName),
      );
      const row = new ToolExecutionComponent(
        event.toolName,
        event.toolCallId,
        event.args,
        { showImages: false },
        renderers,
        ui,
        cwd,
      );
      row.markExecutionStarted();
      rows.set(event.toolCallId, row);
    } else if (event.type === "tool_execution_update") {
      const row = rows.get(event.parentToolCallId ?? event.toolCallId);
      if (!row) return;
      if (!event.parentToolCallId)
        row.updateResult({ ...event.partialResult, isError: false }, true);
      if (event.toolName === fixtureName) previews.push(componentText(row, width));
    } else if (event.type === "tool_execution_end" && !event.parentToolCallId) {
      rows.get(event.toolCallId)?.updateResult({
        ...event.result,
        isError: event.isError,
        durationMs: event.durationMs,
      });
    }
  });
  return { rows, previews, unsubscribe };
}

it("routes native direct and nested tool progress into inline rows and regroups on completion", async () => {
  const root = mkdtempSync(join(tmpdir(), "pi-tool-transcript-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  vi.stubEnv("PI_CODING_AGENT_DIR", root);
  vi.stubEnv("PI_TELEMETRY", "0");
  vi.stubEnv("TMUX", undefined);
  vi.stubEnv("TMUX_PANE", undefined);
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });

  const settingsManager = SettingsManager.inMemory({
    defaultTools: ["+codemode", `+${fixtureName}`],
  });
  const faux = fauxProvider();
  const modelRuntime = await ModelRuntime.create({
    authPath: join(root, "auth.json"),
    modelsPath: null,
    refreshOnCreate: false,
  });
  modelRuntime.registerNativeProvider(faux.provider);
  const resourceLoader = new DefaultResourceLoader({
    cwd: root,
    agentDir: root,
    settingsManager,
    noExtensions: true,
    noSkills: true,
    noPromptTemplates: true,
    noThemes: true,
    noContextFiles: true,
    additionalExtensionPaths: [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    extensionFactories: [
      createCodemodeExtension(),
      (pi) => {
        pi.registerTool({
          name: fixtureName,
          label: "Stream fixture",
          description: "Emit synthetic tool progress.",
          parameters: Type.Object({}),
          async execute(_id, _args, _signal, onUpdate) {
            onUpdate?.({ content: [{ type: "text", text: liveText }], details: undefined });
            return { content: [{ type: "text", text: "synthetic result" }], details: undefined };
          },
        });
      },
    ],
  });
  await resourceLoader.reload();
  expect(resourceLoader.getExtensions().errors).toEqual([]);
  const { session } = await createAgentSession({
    cwd: root,
    agentDir: root,
    modelRuntime,
    model: faux.getModel(),
    resourceLoader,
    settingsManager,
    sessionManager: SessionManager.inMemory(root),
  });
  try {
    await session.bindExtensions({
      mode: "tui",
      uiContext: { getToolsExpanded: () => false } as ExtensionUIContext,
    });
    const view = observeRows(session, root);
    try {
      faux.setResponses([
        fauxAssistantMessage(fauxToolCall(fixtureName, {}), { stopReason: "toolUse" }),
        fauxAssistantMessage(
          fauxToolCall("codemode", { code: `await tools.${fixtureName}({});` }),
          { stopReason: "toolUse" },
        ),
        fauxAssistantMessage("Fixture done."),
      ]);
      await session.prompt("Exercise streaming tool rows.");
      expect(view.previews).toHaveLength(2);
      expect(view.previews[0]).toMatch(
        /fixture_stream[^\n]*\n +Running\s*\n +synthetic live snapshot/,
      );
      expect(view.previews[1]).toMatch(
        /codemode[^\n]*\n +Running · fixture_stream\s*\n +synthetic live snapshot/,
      );
      const settled = [...view.rows.values()]
        .flatMap((row) => row.render(width))
        .map(stripTerminalSequences);
      const first = settled.findIndex((line) => line.includes("✓ fixture_stream"));
      expect(first).toBeGreaterThanOrEqual(0);
      expect(settled[first + 1]).toContain("✓ codemode");
      expect(settled.join("\n")).not.toMatch(/Running|synthetic live snapshot/);
    } finally {
      view.unsubscribe();
    }
  } finally {
    session.dispose();
  }
});
