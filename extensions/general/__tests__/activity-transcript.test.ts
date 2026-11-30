import "../../__tests__/tui-setup";
import {
  AssistantMessageComponent,
  SkillInvocationMessageComponent,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxText, fauxThinking, fauxToolCall } from "@earendil-works/pi-ai";
import {
  Container,
  ProcessTerminal,
  ScrollView,
  TuiAltScreen,
  VStack,
  type Component,
} from "@earendil-works/pi-tui";
import { expect, it, onTestFinished } from "vitest";
import { componentText, leftClickAt } from "../../__tests__/rendering";
import { bindActivityTranscript } from "../activity-transcript";
import { ToolSummaryGroups } from "../tool-summary-groups";

const width = 88;
const theme = { fg: (_color: string, text: string) => text } as Theme;

function transcript(...rows: Component[]) {
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const isPainting = bindActivityTranscript({
    on(event: string, handler: unknown) {
      listeners.set(event, handler as (...args: unknown[]) => unknown);
      return () => listeners.delete(event);
    },
  });
  const chat = new Container();
  for (const row of rows) chat.addChild(row);
  const document = new Container();
  for (const child of [new Container(), new Container(), chat]) document.addChild(child);
  const tui = new TuiAltScreen(new ProcessTerminal());
  tui.setLayoutRoot(new VStack([new ScrollView(document, { primary: true })]));
  listeners.get("session_start")?.(
    {},
    {
      mode: "tui",
      ui: {
        getToolsExpanded: () => false,
        setWidget: (_key: string, create: (view: TuiAltScreen, theme: Theme) => Component) =>
          create(tui, theme),
      },
    },
  );
  onTestFinished(() => {
    listeners.get("session_shutdown")?.();
  });
  return {
    isPainting,
    text: () => componentText(chat, width),
    thinkingStarted: () =>
      listeners.get("message_update")?.({
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
      }),
    click(label: string) {
      const lines = componentText(chat, width).split("\n");
      const y = lines.findIndex((line) => line.includes(label));
      expect(y).toBeGreaterThanOrEqual(0);
      expect(chat.handleMouse(leftClickAt(y, width, lines.length))).toMatchObject({
        handled: true,
      });
    },
  };
}

it("moves live final-message thinking into completed work without folding the answer", () => {
  const thought = fauxThinking(`${"Preliminary reasoning. ".repeat(8)}\n\nFinal thought detail.`);
  const answer = fauxText("**Fixture answer** remains native.");
  const complete = fauxAssistantMessage([thought, answer]);
  const row = new AssistantMessageComponent(undefined, true);
  const live = transcript(row);
  row.updateContent(fauxAssistantMessage(thought), true);
  live.thinkingStarted();
  expect(live.text()).toContain("└─ … thinking");
  row.updateContent(complete, false);

  expect(live.text()).toMatch(/Work · 1 thought[\s\S]*Fixture answer remains native\./);
  expect(live.text()).not.toContain("Final thought detail.");
  live.click("Work · 1 thought");
  expect(live.text()).toContain("✓ thinking");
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
  expect(screen).not.toContain("Work ·");
});

it("retries a failed projection with normal tool grouping restored", () => {
  const render = (line: string) => ({ render: () => [line], invalidate() {} });
  let isPainting = () => false;
  const groups = new ToolSummaryGroups(
    () => false,
    () => isPainting(),
  );
  groups.setExpansionSource(() => false);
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
