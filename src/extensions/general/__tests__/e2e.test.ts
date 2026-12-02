import "../../../packages/pi/test-support/tui-setup";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import {
  fauxAssistantMessage,
  fauxProvider,
  fauxText,
  fauxThinking,
  fauxToolCall,
} from "@earendil-works/pi-ai";
import { stripTerminalSequences, type TUI } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { expect, it, onTestFinished, vi } from "vitest";
import { componentText } from "../../../packages/pi/test-support/rendering";
import { isolatedTmux } from "../../../packages/pi/test-support/tmux";

const width = 80;
const fixtureName = "fixture_stream";
const liveText = "synthetic live snapshot";

const screenRow = (screen: string, label: string) =>
  screen.split("\n").findIndex((line) => line.includes(label));

function openFullscreen(
  { root, command, waitFor }: ReturnType<typeof isolatedTmux>,
  columns: number,
  rows: number,
  ...args: string[]
) {
  const target = "activity";
  const agent = join(root, "agent");
  mkdirSync(agent);
  writeFileSync(
    join(agent, "settings.json"),
    JSON.stringify({ quietStartup: true, hideThinkingBlock: false }),
  );
  const cli = join(
    process.cwd(),
    "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
  );
  command(
    "new-session",
    "-d",
    "-s",
    target,
    "-x",
    String(columns),
    "-y",
    String(rows),
    "-c",
    root,
    "env",
    "-i",
    `HOME=${root}`,
    `PATH=${process.env.PATH ?? "/usr/bin:/bin"}`,
    "TERM=screen-256color",
    `PI_CODING_AGENT_DIR=${agent}`,
    "PI_TELEMETRY=0",
    process.execPath,
    cli,
    "--offline",
    "-na",
    "--no-mcp",
    "--tui-mode",
    "fullscreen",
    "-e",
    fileURLToPath(new URL("../dist/index.js", import.meta.url)),
    ...args,
  );
  const send = (...keys: string[]) => command("send-keys", "-t", target, ...keys);
  return {
    wait: (matches: (screen: string) => boolean) => waitFor(target, matches),
    send,
    click(screen: string, label: string, column = 8) {
      const row = screenRow(screen, label) + 1;
      expect(row).toBeGreaterThan(0);
      send("-l", `\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`);
    },
  };
}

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
    const uiContext: Pick<ExtensionUIContext, "getToolsExpanded" | "setWidget"> = {
      getToolsExpanded: () => false,
      setWidget() {},
    };
    await session.bindExtensions({ mode: "tui", uiContext: uiContext as ExtensionUIContext });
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
      const paint = () =>
        [...view.rows.values()].flatMap((row) => row.render(width)).map(stripTerminalSequences);
      const settled = paint();
      const first = settled.findIndex((line) => line.includes("✓ fixture_stream"));
      expect(first).toBeGreaterThanOrEqual(0);
      expect(settled[first + 1]).toContain("✓ codemode");
      expect(settled.join("\n")).not.toMatch(/Running|synthetic live snapshot/);

      // Pi can repaint retained rows after quitting or replacing the session.
      await session.extensionRunner.emit({ type: "session_shutdown", reason: "quit" });
      session.dispose();
      expect(paint()).toEqual(settled);
    } finally {
      view.unsubscribe();
    }
  } finally {
    session.dispose();
  }
});

it("keeps a restored tool failure in the agent fold with independent native disclosure", async () => {
  const terminal = isolatedTmux("pi-activity-e2e-");
  const session = SessionManager.create(terminal.root, join(terminal.root, "sessions"));
  session.appendMessage({ role: "user", content: "Synthetic request", timestamp: Date.now() });
  const fixtures = ["first", "failed", "second"];
  session.appendMessage(
    fauxAssistantMessage(
      fixtures.map((id) => fauxToolCall("bash", { command: `printf '${id} fixture'` }, { id })),
      { stopReason: "toolUse" },
    ),
  );
  for (const id of fixtures) {
    session.appendMessage({
      role: "toolResult",
      toolCallId: id,
      toolName: "bash",
      content: [{ type: "text", text: `Saved output: ${id}.` }],
      isError: id === "failed",
      timestamp: Date.now(),
    });
  }
  session.appendMessage(
    fauxAssistantMessage([
      fauxThinking(`${"A synthetic thought. ".repeat(10)}\n\nRestored thinking detail.`),
      fauxText("**The fixture answer** stays visible."),
    ]),
  );
  session.appendMessage({ role: "user", content: "Synthetic follow-up", timestamp: Date.now() });
  const sessionFile = session.getSessionFile();
  if (!sessionFile) throw new Error("Expected a persisted fixture session");
  const { click, send, wait } = openFullscreen(terminal, 110, 55, "--session", sessionFile);
  const folded = await wait((screen) =>
    screen.includes("▸ agent · 3 tools · 1 failed · 1 thought"),
  );
  expect(folded).toMatch(/^ ▸ agent · 3 tools · 1 failed · 1 thought/m);
  expect(folded).toContain("The fixture answer stays visible.");
  expect(folded).not.toContain("Restored thinking detail.");
  expect(folded).not.toContain("✗ bash");
  click(folded, "agent · 3 tools");
  const open = await wait((screen) => screen.includes("▸  ✓ thinking"));
  expect(open).not.toContain("Restored thinking detail.");
  expect(open).toMatch(
    /^ ▾ agent[^\n]*\n   ▸  ✓ bash[^\n]*first fixture[^\n]*\n   ▸  ✗ bash[^\n]*failed fixture[^\n]*\n   ▸  ✓ bash[^\n]*second fixture[^\n]*\n   ▸  ✓ thinking/m,
  );
  click(open, "▸  ✓ thinking");
  const detail = await wait((screen) => screen.includes("Restored thinking detail."));
  expect(detail).toContain("▾  ✓ thinking");
  expect(detail).toMatch(/▸  ✓ bash[^\n]*first fixture/);
  expect(detail).toMatch(/Restored thinking detail\.[\s\S]+The fixture answer stays visible\./);
  click(detail, "first fixture");
  const tool = await wait((screen) => screen.includes("Saved output: first."));
  expect(tool).not.toContain("Saved output: second.");
  expect(tool).toContain("▾ agent · 3 tools · 1 failed");
  expect(tool).toMatch(
    /^   ▾  ✓ bash +printf 'first fixture'[^\n]*\n[^\S\n]*\n {6}\$ printf 'first fixture'/m,
  );
  // Use a different cell on the same header so Pi does not treat it as a double-click selection.
  click(tool, "▾  ✓ bash", 4);
  const closed = await wait(
    (screen) => screen.includes("▸  ✓ bash") && !screen.includes("Saved output: first."),
  );
  expect(closed).toMatch(/▸  ✓ bash[^\n]*first fixture/);
  expect(closed).toMatch(/▸  ✓ bash[^\n]*second fixture/);
  expect(closed).toContain("▾  ✓ thinking");
  expect(closed).toContain("Restored thinking detail.");
  click(closed, "failed fixture");
  const failure = await wait((screen) => screen.includes("Saved output: failed."));
  expect(failure).not.toContain("Saved output: first.");
  expect(failure).not.toContain("Saved output: second.");
  click(failure, "▾ agent");
  await wait((screen) => screen.includes("▸ agent") && !screen.includes("Saved output:"));
  send("C-o");
  const expanded = await wait(
    (screen) => screen.includes("Saved output: second.") && screen.includes("▾ agent"),
  );
  expect(expanded).toContain("The fixture answer stays visible.");
  expect(expanded).toContain("▾  ✓ thinking");
  expect(expanded).toContain("Restored thinking detail.");
  expect(expanded).toMatch(/▾  ✓ bash[^\n]*first fixture/);
  expect(expanded).toMatch(/▾  ✗ bash[^\n]*failed fixture/);
  expect(expanded).toMatch(/▾  ✓ bash[^\n]*second fixture/);
  click(expanded, "second fixture", 4);
  const individual = await wait(
    (screen) =>
      /▸  ✓ bash[^\n]*second fixture/.test(screen) && !screen.includes("Saved output: second."),
  );
  expect(individual).toContain("Saved output: first.");
  click(individual, "▾ agent", 3);
  const hidden = await wait((screen) => screen.includes("▸ agent"));
  expect(hidden).not.toContain("Saved output:");
  send("C-o");
  const compact = await wait(
    (screen) => screen.includes("Tool output: collapsed") && screen.includes("▸ agent"),
  );
  click(compact, "▸ agent", 5);
  const reopened = await wait((screen) => screen.includes("▸  ✗ bash"));
  expect(reopened).not.toContain("Saved output:");
  expect(reopened).toContain("The fixture answer stays visible.");
});

it("keeps the newest turn unfolded until the next request in fullscreen", async () => {
  const terminal = isolatedTmux("pi-live-viewport-");
  const { click, send, wait } = openFullscreen(
    terminal,
    90,
    34,
    "-e",
    fileURLToPath(new URL("./fixtures/viewport-stream.ts", import.meta.url)),
    "--provider",
    "viewport-fixture",
    "--model",
    "preview",
    "--tools",
    "bash,codemode",
    "Run both checks and summarize the results.",
  );
  const release = (name: string) => writeFileSync(join(terminal.root, name), "");
  const visible = (text: string) => wait((screen) => screen.includes(text));

  const first = await wait((screen) => /^ +Scan line 1\./m.test(screen));
  expect(first).toMatch(/phase=scan[^\n]*\n +Running\s*\n +Scan line 1\./);
  release("fill-scan");
  const full = await visible("Scan line 24.");
  expect(full.match(/^ +Scan line \d+\./gm)).toHaveLength(14);
  expect(full).not.toMatch(/^ +Scan line 1\./m);
  const overPanel = screenRow(full, "Scan line 24.") + 1;
  send("-l", `\x1b[<64;12;${overPanel}M`);
  const browsed = await wait(
    (screen) => screen.includes("Scan line 23.") && !screen.includes("Scan line 24."),
  );
  expect(screenRow(browsed, "phase=scan")).toBe(screenRow(full, "phase=scan"));
  send("-l", `\x1b[<65;12;${overPanel}M`);
  await visible("Scan line 24.");
  release("finish-scan");

  const next = await visible("Running · Codemode");
  expect(next).toMatch(/codemode[^\n]*\n +Running · Codemode\s*\n +… bash/);
  expect(next).not.toContain("Scan line 24.");
  release("finish-validation");

  const pause = "Pause at this line.";
  const paused = await visible(pause);
  const pauseRow = screenRow(paused, pause);
  expect(pauseRow).toBeGreaterThan(0);
  send("-l", "\x1b[<65;12;4M".repeat(48));
  release("continue-answer");
  const continuing = await visible("Answer continues.");
  expect(screenRow(continuing, pause)).toBe(pauseRow);
  release("extend-answer");
  const following = await visible("Answer detail 54.");
  expect(following).not.toContain(pause);

  send("PageUp");
  const reading = await wait(
    (screen) => screen.includes("Answer detail ") && !screen.includes("Answer detail 54."),
  );
  const anchor = reading.match(/^ +Answer detail \d+\./m)?.[0]?.trim();
  if (!anchor) throw new Error(`Expected a visible answer paragraph: ${reading}`);
  release("settle-answer");
  const settled = await visible("Fixture settled");
  expect(screenRow(settled, anchor)).toBe(screenRow(reading, anchor));
  expect(settled).not.toContain("Final answer line.");

  send("-l", "\x1b[1;5H"); // Ctrl+Home
  const fold = "agent · 2 tools";
  const completed = await visible("✓ codemode");
  expect(completed).toContain("✓ bash");
  expect(completed).not.toContain(fold);

  send("-l", "\x1b[1;5F"); // Ctrl+End
  await visible("Final answer line.");
  send("PageUp");
  const reviewing = await wait(
    (screen) => screen.includes("Answer detail ") && !screen.includes("Final answer line."),
  );
  const reviewedLine = reviewing.match(/^ +Answer detail \d+\./m)?.[0]?.trim();
  if (!reviewedLine) throw new Error(`Expected a visible answer paragraph: ${reviewing}`);
  send("-l", "Show the next result.");
  send("Enter");
  const afterFold = await visible("Follow-up settled");
  expect(screenRow(afterFold, reviewedLine)).toBe(screenRow(reviewing, reviewedLine));
  expect(afterFold).not.toContain("Follow-up answer.");

  send("-l", "\x1b[1;5H"); // Ctrl+Home
  const folded = await visible(`▸ ${fold}`);
  expect(folded).not.toContain("✓ codemode");
  const foldRow = screenRow(folded, fold);
  click(folded, fold);
  const opened = await wait(
    (screen) => screen.includes(`▾ ${fold}`) && screen.includes("phase=scan"),
  );
  click(opened, "✓ codemode");
  const detail = await wait((screen) => /^ +Validation finished\./m.test(screen));
  expect(detail).not.toContain("Running · Codemode");
  click(detail, fold, 13);
  const closed = await visible(`▸ ${fold}`);
  expect(screenRow(closed, fold)).toBe(foldRow);
  expect(closed).not.toContain("phase=scan");
  send("-l", "\x1b[1;5F"); // Ctrl+End
  await visible("Follow-up answer.");
});
