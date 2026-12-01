import "../../__tests__/tui-setup";
import {
  AssistantMessageComponent,
  SkillInvocationMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import {
  Container,
  ProcessTerminal,
  TuiAltScreen,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { expect, it, onTestFinished } from "vitest";
import { componentText, leftClickAt } from "../../__tests__/rendering";
import { bindActivityTranscript } from "../transcript/activity-view";
import { LiveToolTail } from "../transcript/live-tool-tail";
import { compactToolRows } from "../transcript/tool-rows";
import { ToolSummaryGroups } from "../transcript/tool-summary-groups";

const width = 88;
const passText = (_color: string, text: string) => text;
const theme = { fg: passText, bg: passText } as Theme;

function transcriptHarness(live = new LiveToolTail()) {
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  let toolsExpanded = false;
  const isPainting = bindActivityTranscript(
    {
      on(event: string, handler: unknown) {
        listeners.set(event, handler as (...args: unknown[]) => unknown);
        return () => listeners.delete(event);
      },
    },
    { interactive: true, toolsExpanded: () => toolsExpanded, settings: () => ({}) },
    live,
  );
  onTestFinished(() => {
    listeners.get("session_shutdown")?.();
  });
  return { mount, isPainting };

  function mount(...rows: Component[]) {
    const chat = new Container();
    for (const row of rows) chat.addChild(row);
    const document = new Container();
    for (const child of [new Container(), new Container(), chat]) document.addChild(child);
    const terminal = new ProcessTerminal();
    Object.defineProperty(terminal, "rows", { value: 48 });
    const tui = new TuiAltScreen(terminal);
    tui.addChild(document);
    let widget: (Component & { dispose?: () => void }) | undefined;
    listeners.get("session_start")?.(
      {},
      {
        mode: "tui",
        ui: {
          setWidget: (_key: string, create: (view: TuiAltScreen, theme: Theme) => Component) =>
            (widget = create(tui, theme)),
        },
      },
    );
    return {
      isPainting,
      setToolsExpanded: (expanded: boolean) => {
        toolsExpanded = expanded;
      },
      setMode: (mode: TUI["mode"]) => {
        // Pi keeps this document when it remounts the transcript in the other mode.
        Object.defineProperty(tui, "mode", { value: mode, configurable: true });
      },
      dispose: () => widget?.dispose?.(),
      startTurn: () => listeners.get("agent_start")?.(),
      endTurn: () => listeners.get("agent_end")?.(),
      dock: () => componentText(widget!, width),
      scrollDock(delta: number) {
        const height = widget!.render(width).length;
        return widget!.handleMouse?.({
          ...leftClickAt(1, width, height),
          x: 5,
          type: "wheel",
          wheelDelta: delta,
        });
      },
      textStarted: () =>
        listeners.get("message_update")?.({ assistantMessageEvent: { type: "text_start" } }),
      append: (row: Component) => chat.addChild(row),
      render: (columns = width) => chat.render(columns),
      text: () => componentText(chat, width),
      thinkingStarted: () =>
        listeners.get("message_update")?.({
          assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
        }),
      clickAt(y: number, columns = width) {
        const lines = chat.render(columns);
        return chat.handleMouse(leftClickAt(y, columns, lines.length));
      },
      click(label: string, columns = width) {
        const lines = componentText(chat, columns).split("\n");
        const y = lines.findIndex((line) => line.includes(label));
        expect(y).toBeGreaterThanOrEqual(0);
        expect(chat.handleMouse(leftClickAt(y, columns, lines.length))).toMatchObject({
          handled: true,
        });
      },
    };
  }
}

const transcript = (...rows: Component[]) => transcriptHarness().mount(...rows);

it("keeps live output out of the transcript and hands off only to a tool with output", () => {
  const live = new LiveToolTail();
  live.setView(() => false);
  const publish = (id: string) => {
    live.start({ toolCallId: id });
    live.update({
      toolCallId: id,
      toolName: "bash",
      partialResult: { content: [{ type: "text", text: `${id} live output` }] },
    });
  };
  const rows = ["first", "last"].map((id) => {
    return new ToolExecutionComponent(
      "bash",
      id,
      {},
      {},
      undefined,
      { requestRender() {} } as TUI,
      "/fixture",
    );
  });
  const view = transcriptHarness(live).mount(...rows);
  view.startTurn();
  publish("first");
  expect(view.dock()).toContain("first live output");
  expect(view.text()).not.toContain("first live output");
  publish("last");
  expect(view.dock()).toContain("last live output");
  expect(view.dock()).not.toContain("first live output");
  for (const row of rows) row.updateResult({ content: [], isError: false });
  expect(view.dock()).toContain("last live output");
  const prose = new AssistantMessageComponent(undefined, false);
  view.append(prose);
  view.textStarted();
  prose.updateContent(fauxAssistantMessage(fauxText("First line of the answer.")), true);
  expect(view.text()).toContain("First line of the answer.");
  view.endTurn();
  expect(view.dock()).toBe("");
});

it("grows the dock to 15 rows and scrolls the output without scrolling the transcript", () => {
  const live = new LiveToolTail();
  live.setView(() => false);
  const row = new ToolExecutionComponent(
    "bash",
    "call",
    {},
    {},
    undefined,
    { requestRender() {} } as TUI,
    "/fixture",
  );
  const view = transcriptHarness(live).mount(row);
  const publish = (count: number) =>
    live.update({
      toolCallId: "call",
      toolName: "bash",
      partialResult: {
        content: [
          {
            type: "text",
            text: Array.from({ length: count }, (_, i) => `line ${i + 1}`).join("\n"),
          },
        ],
      },
    });
  view.startTurn();
  live.start({ toolCallId: "call" });
  expect(view.dock()).toBe("");
  publish(1);
  expect(view.dock().split("\n")).toHaveLength(2);
  const transcript = view.text();
  publish(20);
  expect(view.dock().split("\n")).toHaveLength(15);
  expect(view.dock()).toContain("line 20");
  expect(view.scrollDock(-100)).toMatchObject({ handled: true });
  expect(view.dock().split("\n")[1].trim()).toBe("line 1");
  publish(21);
  expect(view.dock().split("\n")[1].trim()).toBe("line 1");
  expect(view.scrollDock(100)).toMatchObject({ handled: true });
  expect(view.dock()).toContain("line 21");
  expect(view.text()).toBe(transcript);
});

it("keeps newest prose visible when a fold replaces more than one viewport of work", () => {
  const tools = Array.from({ length: 40 }, (_, i) => {
    const row = new ToolExecutionComponent(
      "bash",
      `call-${i}`,
      {},
      {},
      undefined,
      { requestRender() {} } as TUI,
      "/fixture",
    );
    row.updateResult({ content: [{ type: "text", text: `Result ${i}` }], isError: false });
    return row;
  });
  const answer = new AssistantMessageComponent(undefined);
  const view = transcript(new UserMessageComponent("Check the files."), ...tools, answer);
  view.startTurn();
  const highWater = view.render().length;
  expect(highWater).toBeGreaterThan(48);
  const latest = fauxAssistantMessage(fauxText("The latest answer."));
  view.textStarted();
  answer.updateContent(latest, true);
  const visibleAnswer = () =>
    view
      .render()
      .slice(-24)
      .findIndex((line) => line.includes("The latest answer."));
  const streamingRow = visibleAnswer();
  expect(streamingRow).toBeGreaterThanOrEqual(0);
  answer.updateContent(latest, false);
  expect(view.render().length).toBeLessThan(highWater);
  expect(visibleAnswer()).toBeGreaterThanOrEqual(0);
  expect(view.text()).toContain("▸ agent · 40 tools");
});

it.each([false, true])(
  "keeps thinking disclosure independent of the answer (native hide: %s)",
  (hideThinking) => {
    const thought = fauxThinking(
      `**Preliminary reasoning.** ${"More context. ".repeat(8)}\n\nFinal thought detail.`,
    );
    const answer = fauxText("**Fixture answer** remains native.");
    const complete = fauxAssistantMessage([thought, answer]);
    const row = new AssistantMessageComponent(undefined, hideThinking);
    const live = transcript(row);
    row.updateContent(fauxAssistantMessage(fauxThinking("First partial thought.")), true);
    live.thinkingStarted();
    expect(live.text()).toMatch(/▸ {2}… thinking +First partial thought\./);
    live.click("▸  … thinking");
    row.updateContent(fauxAssistantMessage(thought), true);
    expect(live.text()).toMatch(/▾ {2}… thinking +Preliminary reasoning\./);
    expect(live.text()).toContain("Final thought detail.");
    row.updateContent(complete, false);

    expect(live.text()).toMatch(/agent · 1 thought[\s\S]*Fixture answer remains native\./);
    expect(live.text()).not.toContain("Final thought detail.");
    live.click("agent · 1 thought");
    expect(live.text()).toMatch(/▾ {2}✓ thinking +Preliminary reasoning\./);
    expect(live.text()).toContain("Final thought detail.");
    live.click("▾  ✓ thinking");
    expect(live.text()).toContain("▸  ✓ thinking");
    expect(live.text()).not.toContain("Final thought detail.");
  },
);

it("uses the rebuilt native layout when a setting omits settled thinking", () => {
  const message = fauxAssistantMessage([fauxThinking("Settled thought."), fauxText("Answer.")]);
  const row = new AssistantMessageComponent(message, false);
  const view = transcript(row);
  expect(view.text()).toContain("agent · 1 thought");

  row.setHiddenThinkingLabel("");
  row.setHideThinkingBlock(true);
  expect(view.text()).not.toContain("agent ·");
  expect(view.text()).toContain("Answer.");

  row.setHideThinkingBlock(false);
  expect(view.text()).toContain("agent · 1 thought");
});

it("does not fold unanswered work into the answer to a skill-only request", () => {
  const update = new AssistantMessageComponent(
    fauxAssistantMessage([fauxText("Unanswered progress"), fauxToolCall("bash", {})], {
      stopReason: "toolUse",
    }),
  );
  const skill = new SkillInvocationMessageComponent({
    name: "fixture",
    location: "/fixture/SKILL.md",
    content: "Synthetic skill",
    userMessage: undefined,
  });
  const answer = new AssistantMessageComponent(
    fauxAssistantMessage("Answer to the skill request."),
  );
  const screen = transcript(update, skill, answer).text();
  expect(screen).toContain("Unanswered progress");
  expect(screen).toContain("Answer to the skill request.");
  expect(screen).not.toContain("agent ·");
});

it("uses one non-clickable gap between progress and an unfinished tool", () => {
  const harness = transcriptHarness();
  const groups = new ToolSummaryGroups({
    expanded: () => false,
    noticesVisible: () => false,
    projecting: harness.isPainting,
  });
  const call = fauxToolCall("bash", {}, { id: "pending" });
  const progress = "I’ll check the output.";
  const message = (text: string) =>
    fauxAssistantMessage([fauxText(text), call], { stopReason: "toolUse" });
  const update = new AssistantMessageComponent(message(progress));
  const pending = new ToolExecutionComponent(
    "bash",
    call.id,
    call.arguments,
    {},
    compactToolRows("bash", () => undefined, groups, new LiveToolTail()),
    { requestRender() {} } as TUI,
    "/fixture",
  );
  const view = harness.mount(update, pending);
  const separatingLines = () =>
    view
      .text()
      .split("\n")
      .map((line) => line.trim());
  const beforeResult = [progress, "", expect.stringMatching(/^… bash\b/u)];
  expect(separatingLines().slice(0, 3)).toEqual(beforeResult);
  update.updateContent(message(`${progress}\n\n[link]: https://example.invalid`));
  expect(separatingLines().slice(0, 3)).toEqual(beforeResult);
  update.updateContent(message(progress));
  pending.updateResult(
    { content: [{ type: "text", text: "Partial output" }], isError: false },
    true,
  );
  expect(separatingLines().slice(0, 3)).toEqual([
    progress,
    "",
    expect.stringContaining("▸  … bash"),
  ]);
  expect(view.clickAt(1)?.handled).not.toBe(true);
  view.click("▸  … bash");
  expect(view.text()).toContain("Partial output");
  pending.updateResult({ content: [{ type: "text", text: "Finished output" }], isError: false });
  view.append(new AssistantMessageComponent(fauxAssistantMessage("Done.")));
  view.click("▸ agent");
  expect(view.text()).toMatch(/▾ agent · 1 tool[^\n]*\n[^\S\n]*▾ {2}✓ bash/);
  expect(view.text()).toContain("Finished output");
});

it("keeps updates and answers visibly separate from collapsed folds", () => {
  const turn = (id: string, progress: string) => {
    const call = fauxToolCall("bash", {}, { id });
    const assistant = new AssistantMessageComponent(
      fauxAssistantMessage([fauxText(progress), call], { stopReason: "toolUse" }),
    );
    const tool = new ToolExecutionComponent(
      "bash",
      call.id,
      call.arguments,
      {},
      undefined,
      { requestRender() {} } as TUI,
      "/fixture",
    );
    tool.updateResult({
      content: [{ type: "text", text: `Finished tool ${id}.` }],
      isError: false,
    });
    return [assistant, tool];
  };
  const answer = new AssistantMessageComponent(fauxAssistantMessage("The final answer."));
  const prompt = new UserMessageComponent("Run both checks.");
  const view = transcript(
    prompt,
    ...turn("first", ""),
    ...turn("second", "Visible progress."),
    answer,
  );
  const lines = () =>
    view
      .text()
      .trim()
      .split("\n")
      .map((line) => line.trim());
  expect(lines()).toEqual([
    "Run both checks.",
    "", // Native user panel padding.
    "", // Uncolored gap outside the panel.
    "▸ agent · 1 tool",
    "",
    "Visible progress.",
    "",
    "▸ agent · 1 tool",
    "",
    "The final answer.",
  ]);
});

it("preserves update paragraphs and independent thinking folds within one assistant message", () => {
  const message = fauxAssistantMessage(
    [
      fauxThinking("First thought."),
      fauxText("An ordinary progress update.\n\nIt keeps its second paragraph."),
      fauxThinking("Second thought."),
      fauxToolCall("bash", {}),
    ],
    { stopReason: "toolUse" },
  );
  const work = new AssistantMessageComponent(fauxAssistantMessage(fauxThinking("Live thought.")));
  const view = transcript(new UserMessageComponent("Check the output."), work);
  work.updateContent(message, true);
  expect(view.text()).toMatch(
    /Check the output\.[^\S\n]*\n[^\S\n]*\n[^\S\n]*\n[^\S\n]*▸ {2}✓ thinking/,
  );
  expect(view.text()).toMatch(
    /First thought\.[\s\S]*progress update\.[^\S\n]*\n[^\S\n]*\n[^\S\n]*It keeps its second paragraph\.[\s\S]*Second thought\./,
  );

  work.updateContent(message, false);
  const settled = transcript(work, new AssistantMessageComponent(fauxAssistantMessage("Done.")));
  expect(settled.text()).toMatch(
    /▸ agent · 1 thought[\s\S]*progress update\.[\s\S]*▸ agent · 1 thought/,
  );
  settled.click("agent · 1 thought");
  expect(settled.text()).toContain("First thought.");
  expect(settled.text()).not.toContain("Second thought.");
  settled.click("✓ thinking");
  expect(settled.text()).toContain("▾ agent · 1 thought");
});

it("does not carry a global fold override across a return from regular mode", () => {
  const row = new AssistantMessageComponent(
    fauxAssistantMessage([fauxThinking("Private thought."), fauxText("Answer.")]),
  );
  const view = transcript(row);
  view.click("▸ agent");
  view.setToolsExpanded(true);
  view.click("▾ agent");
  expect(view.text()).toContain("▸ agent");
  view.setMode("regular");
  view.setToolsExpanded(false);
  expect(view.text()).not.toContain("agent ·");
  view.setToolsExpanded(true);
  expect(view.text()).not.toContain("agent ·");
  view.setMode("fullscreen");
  expect(view.text()).toContain("▾ agent");
  view.setToolsExpanded(false);
  expect(view.text()).toContain("▾ agent"); // The earlier local choice survives.
});

it("reuses a settled expanded frame without keeping stale output or hit targets", () => {
  const harness = transcriptHarness();
  const groups = new ToolSummaryGroups({
    expanded: () => false,
    noticesVisible: () => false,
    projecting: harness.isPainting,
  });
  const tool = new ToolExecutionComponent(
    "read",
    "test-read",
    { path: "output.txt" },
    {},
    compactToolRows("read", () => undefined, groups, new LiveToolTail()),
    { requestRender() {} } as TUI,
    "/fixture",
  );
  const updateResult = (text: string) =>
    tool.updateResult({ content: [{ type: "text", text }], isError: false });
  updateResult("Saved result line\n".repeat(4096) + "Last line");
  const view = harness.mount(
    new UserMessageComponent("Check the output."),
    new AssistantMessageComponent(
      fauxAssistantMessage(fauxText("Reading the file."), { stopReason: "toolUse" }),
    ),
    tool,
    new AssistantMessageComponent(
      fauxAssistantMessage([fauxThinking("Thought.\n\nPrivate detail."), fauxText("Done.")]),
    ),
  );
  view.click("▸ agent");
  view.click("▸  ✓ read");
  const first = view.render();
  expect(first.length).toBeGreaterThan(4096);
  expect(view.render()).toBe(first);

  const narrower = view.render(28);
  expect(narrower).not.toBe(first);
  expect(view.render(28)).toBe(narrower);
  view.click("✓ thinking", 28);
  const withThinking = view.render(28);
  expect(withThinking.join("\n")).toContain("Private detail.");
  expect(view.render(28)).toBe(withThinking);
  view.click("▾  ✓ read", 28);
  expect(view.text()).not.toContain("Last line");
  view.click("▸  ✓ read");
  updateResult("Fresh result line");
  const refreshed = view.render();
  expect(refreshed.join("\n")).toContain("Fresh result line");
  expect(refreshed.join("\n")).not.toContain("Last line");
  expect(view.render()).toBe(refreshed);
});

it("moves the projection on rebind even if the old widget is disposed later", () => {
  const { mount } = transcriptHarness();
  const answer = () =>
    new AssistantMessageComponent(
      fauxAssistantMessage([fauxThinking("Thought."), fauxText("Answer.")]),
      true,
    );
  const first = mount(answer());
  expect(first.text()).toContain("agent · 1 thought");
  const second = mount(answer());
  expect(first.text()).not.toContain("agent ·");
  first.dispose();
  expect(second.text()).toContain("agent · 1 thought");
  second.dispose();
  expect(second.text()).not.toContain("agent ·");
});

it("retries a failed projection with normal tool grouping restored", () => {
  const render = (line: string) => ({ render: () => [line], invalidate() {} });
  let isPainting = () => false;
  const groups = new ToolSummaryGroups({
    expanded: () => false,
    noticesVisible: () => false,
    projecting: () => isPainting(),
  });
  groups.observe(
    fauxAssistantMessage(
      [fauxToolCall("bash", {}, { id: "first" }), fauxToolCall("bash", {}, { id: "second" })],
      { stopReason: "toolUse" },
    ),
  );
  const seen: boolean[] = [];
  const fault = {
    render() {
      seen.push(isPainting());
      if (isPainting()) throw new Error("Unsupported projection");
      return [];
    },
    invalidate() {},
  };
  const view = transcript(
    fault,
    groups.row("first", render("first tool")),
    render("native gap"),
    groups.row("second", render("second tool")),
  );
  isPainting = view.isPainting;
  expect(view.text()).toBe("first tool\nsecond tool\nnative gap");
  expect(seen).toEqual([true, false]);
});
