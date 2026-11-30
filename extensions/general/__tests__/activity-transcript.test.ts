import "../../__tests__/tui-setup";
import { AssistantMessageComponent, type Theme } from "@earendil-works/pi-coding-agent";
import { fauxAssistantMessage, fauxText, fauxThinking } from "@earendil-works/pi-ai";
import {
  Container,
  ProcessTerminal,
  ScrollView,
  TuiAltScreen,
  VStack,
  type Component,
} from "@earendil-works/pi-tui";
import { expect, it, onTestFinished } from "vitest";
import { componentText } from "../../__tests__/rendering";
import { bindActivityTranscript } from "../activity-transcript";

const width = 88;
const theme = { fg: (_color: string, text: string) => text } as Theme;

function transcript(row: Component) {
  const listeners = new Map<string, (...args: unknown[]) => unknown>();
  const activityMounted = bindActivityTranscript({
    on(event: string, handler: unknown) {
      listeners.set(event, handler as (...args: unknown[]) => unknown);
      return () => listeners.delete(event);
    },
  });
  const chat = new Container();
  chat.addChild(row);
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
  expect(activityMounted()).toBe(true);
  return {
    text: () => componentText(chat, width),
    thinkingStarted: () =>
      listeners.get("message_update")?.({
        assistantMessageEvent: { type: "thinking_delta", contentIndex: 0 },
      }),
    click(label: string) {
      const lines = componentText(chat, width).split("\n");
      const y = lines.findIndex((line) => line.includes(label));
      expect(y).toBeGreaterThanOrEqual(0);
      expect(
        chat.handleMouse({
          type: "click",
          button: "left",
          x: 6,
          y,
          screenX: 6,
          screenY: y,
          width,
          height: lines.length,
          shift: false,
          alt: false,
          ctrl: false,
        }),
      ).toMatchObject({ handled: true });
    },
  };
}

it("folds final-message thinking without folding the answer, both live and from history", () => {
  const thought = fauxThinking(`${"Preliminary reasoning. ".repeat(8)}\n\nFinal thought detail.`);
  const answer = fauxText("**Fixture answer** remains native.");
  const complete = fauxAssistantMessage([thought, answer]);
  const row = new AssistantMessageComponent(undefined, true);
  const live = transcript(row);
  row.updateContent(fauxAssistantMessage(thought), true);
  live.thinkingStarted();
  expect(live.text()).toContain("└─ … thinking");
  row.updateContent(complete, false);

  const fromHistory = transcript(new AssistantMessageComponent(structuredClone(complete), true));
  for (const view of [live, fromHistory]) {
    expect(view.text()).toMatch(/▸ Work · 1 thought\n\n +Fixture answer remains native\./);
    expect(view.text()).not.toMatch(/Thinking\.\.\.|Final thought detail\./);
    view.click("Work · 1 thought");
    expect(view.text()).toContain("└─ ✓ thinking");
    expect(view.text()).not.toContain("Final thought detail.");
    view.click("✓ thinking");
    expect(view.text()).toMatch(/Final thought detail\.[\s\S]*Fixture answer remains native\./);
  }
});
