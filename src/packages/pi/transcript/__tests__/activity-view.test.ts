import "../../test-support/tui-setup";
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
  ScrollView,
  TuiAltScreen,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { expect, it, onTestFinished } from "vitest";
import { componentText, leftClickAt } from "../../test-support/rendering";
import { bindActivityTranscript } from "../activity-view";
import { LiveToolTail } from "../live-tool-tail";
import { compactToolRows } from "../tool-rows";
import { ToolSummaryGroups } from "../tool-summary-groups";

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
    const viewport = new ScrollView(document, { follow: "end" });
    Object.defineProperty(tui, "getPrimaryScrollView", { value: () => viewport });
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
      scrollPanel(delta: number) {
        const lines = componentText(chat, width).split("\n");
        const y = lines.findIndex((line) => line.trim() === "Running");
        expect(y).toBeGreaterThanOrEqual(0);
        return chat.handleMouse({
          ...leftClickAt(y, width, lines.length),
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
      screen(height: number) {
        if (!viewport.viewportHeight) viewport.updateLayout(0, height, () => {});
        const lines = componentText(document, width).split("\n");
        viewport.updateLayout(lines.length, height, () => {});
        return lines.slice(viewport.scrollTop, viewport.scrollTop + height).join("\n");
      },
      scrollTo(top: number) {
        viewport.scrollTo(top, { disableFollow: true });
      },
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

it("shows output immediately below its tool and hands off only to a tool with output", () => {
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
  publish("first");
  expect(view.text()).toMatch(/\{\} *\n +Running *\n +first live output[^\n]*\n[^\n]*bash/);
  publish("last");
  expect(view.text()).toMatch(/\{\} *\n +Running *\n +last live output/);
  expect(view.text()).not.toContain("first live output");

  // Opening the owner must not move a preview above its header to the other active tool.
  rows[1].setExpanded(true);
  expect(view.text()).not.toContain("Running");
  rows[1].setExpanded(false);
  expect(view.text()).toContain("last live output");

  rows[1].updateResult({ content: [], isError: false });
  expect(view.text()).toContain("first live output");
  expect(view.text()).not.toContain("last live output");
  rows[0].updateResult({ content: [], isError: false });
  expect(view.text()).not.toContain("Running");
});

it("grows the inline panel to 15 rows and scrolls the output in place", () => {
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
  live.start({ toolCallId: "call" });
  const baseHeight = view.render().length;
  expect(view.text()).not.toContain("Running");
  publish(1);
  expect(view.render()).toHaveLength(baseHeight + 2);
  publish(20);
  expect(view.render()).toHaveLength(baseHeight + 15);
  expect(view.text()).toContain("line 20");
  expect(view.scrollPanel(-100)).toMatchObject({ handled: true });
  expect(view.text()).toMatch(/Running *\n +line 1 *\n/);
  publish(21);
  expect(view.text()).toMatch(/Running *\n +line 1 *\n/);
  expect(view.scrollPanel(100)).toMatchObject({ handled: true });
  expect(view.text()).toContain("line 21");
  expect(view.render()).toHaveLength(baseHeight + 15);
});

it("keeps a short answer in place at completion while following the end", () => {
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
  const latest = fauxAssistantMessage(fauxText("Answer start.\n\nAnswer middle.\n\nAnswer end."));
  view.textStarted();
  answer.updateContent(latest, true);
  const streaming = view.screen(12).split("\n");
  const lastLine = streaming.findIndex((line) => line.includes("Answer end."));
  expect(lastLine).toBeGreaterThanOrEqual(0);

  answer.updateContent(latest, false);
  const settled = view.screen(12).split("\n");
  expect(settled[lastLine]).toContain("Answer end.");
  expect(settled.join("\n")).not.toContain("agent ·");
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

    expect(live.text()).toContain("Final thought detail.");
    live.append(new UserMessageComponent("Follow up."));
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
  const view = transcript(row, new UserMessageComponent("Follow up."));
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
  view.append(new UserMessageComponent("Follow up."));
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
    new UserMessageComponent("Follow up."),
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
    "",
    "Follow up.",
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
  const settled = transcript(
    work,
    new AssistantMessageComponent(fauxAssistantMessage("Done.")),
    new UserMessageComponent("Follow up."),
  );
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
  const view = transcript(row, new UserMessageComponent("Follow up."));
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
    new UserMessageComponent("Follow up."),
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
  const first = mount(answer(), new UserMessageComponent("Follow up."));
  expect(first.text()).toContain("agent · 1 thought");
  const second = mount(answer(), new UserMessageComponent("Follow up."));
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

it("keeps prose reading position anchored when thinking toggle reuses Markdown slots", () => {
  const message = fauxAssistantMessage([
    fauxThinking("Thought A1.\n\nThought A2.\n\nThought A3."),
    fauxText("First prose 1.\n\nFirst prose 2.\n\nFirst prose 3."),
    fauxThinking("Thought B1.\n\nThought B2."),
    fauxText("Second prose 1.\n\nSecond prose 2.\n\nSecond prose 3."),
  ]);
  const row = new AssistantMessageComponent(message, false);
  const view = transcript(row, new UserMessageComponent("Follow up."));

  // Paint initial frame and scroll to the start of the first prose block.
  view.screen(6);
  const initialLines = view.text().split("\n");
  const firstProseLine = initialLines.findIndex((line) => line.includes("First prose 1."));
  expect(firstProseLine).toBeGreaterThan(0);
  const readContentContainer = (value: unknown): Container => {
    if (
      typeof value === "object" &&
      value !== null &&
      "contentContainer" in value &&
      value.contentContainer instanceof Container
    ) {
      return value.contentContainer;
    }
    throw new Error("Expected AssistantMessageComponent.contentContainer to be a Container");
  };
  const container = readContentContainer(row);
  const markdownChildren = () =>
    container.children.filter((child) => child.constructor.name === "Markdown");
  const [firstBefore] = markdownChildren();

  view.scrollTo(firstProseLine);
  expect(view.screen(6).split("\n")[0]).toContain("First prose 1.");

  // Hiding thinking shifts Pi 1.10's markdownSlots so the first text block's Markdown instance
  // is reused for the second text block.
  row.setHideThinkingBlock(true);
  const afterToggle = view.screen(6).split("\n");
  const [, secondAfter] = markdownChildren();
  expect(secondAfter).toBe(firstBefore);
  expect(afterToggle[0]).toContain("First prose 1.");
});
