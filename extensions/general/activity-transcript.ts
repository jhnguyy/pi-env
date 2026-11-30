import {
  AssistantMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
  type ExtensionAPI,
  type MessageEndEvent,
  type Theme,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  MouseRegion,
  ScrollView,
  Spacer,
  Text,
  VStack,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { projectActivity, type ActivityKind } from "./activity-groups";
import { shortDescription } from "../_shared/tool-render";
import { summaryRow } from "./tool-rows";

type Assistant = Extract<MessageEndEvent["message"], { role: "assistant" }>;
// Private Pi 1.7 shapes. Keep these reads here so the stock renderer can fail open.
type AssistantView = {
  lastMessage?: Assistant;
  isStreaming?: boolean;
  contentContainer?: Container;
  outputPad?: number;
};
type ToolView = {
  result?: { isError?: boolean; content: readonly { type: string }[] };
  isPartial?: boolean;
};

type Block = { name: "thinking" | "update"; text: string; start: number; end: number };

// The built extension and bundled CLI can load distinct copies of the SDK classes.
function isHost<T>(value: unknown, type: abstract new (...args: never[]) => T): value is T {
  return (
    value instanceof type ||
    (typeof value === "object" && value !== null && value.constructor?.name === type.name)
  );
}

function hostShape<T extends object>(component: Component): Component & T {
  return component as Component & T;
}

function assistant(row: Component): AssistantView | undefined {
  return isHost(row, AssistantMessageComponent) ? hostShape<AssistantView>(row) : undefined;
}

function tool(row: Component): ToolView | undefined {
  return isHost(row, ToolExecutionComponent) ? hostShape<ToolView>(row) : undefined;
}

function messageRows(message?: Assistant): Block[] {
  if (!message) return [];
  const result: Block[] = [];
  for (let i = 0; i < message.content.length; i++) {
    const block = message.content[i];
    if (block.type === "text" && block.text.trim()) {
      result.push({ name: "update", text: block.text, start: i, end: i });
    }
    if (block.type !== "thinking") continue;
    const start = i;
    const parts: string[] = [];
    for (; i < message.content.length; i++) {
      const part = message.content[i];
      if (part.type !== "thinking") break;
      if (part.thinking.trim()) parts.push(part.thinking);
    }
    i--;
    if (parts.length) result.push({ name: "thinking", text: parts.join(" "), start, end: i });
  }
  return result;
}

function hasImages(view: ToolView): boolean {
  return view.result?.content.some((part) => part.type === "image") ?? false;
}

function kind(row: Component): ActivityKind {
  if (isHost(row, UserMessageComponent)) return "user";
  const a = assistant(row);
  if (a) {
    const message = a.lastMessage;
    if (a.isStreaming || !message) return "interrupted";
    if (message.stopReason === "toolUse") return "work";
    if (
      message.stopReason === "stop" &&
      !message.content.some((part) => part.type === "toolCall") &&
      message.content.some((part) => part.type === "text" && part.text.trim())
    )
      return "answer";
    return "interrupted";
  }
  const t = tool(row);
  if (t?.result && !t.isPartial && !t.result.isError && !hasImages(t)) return "work";
  return "boundary";
}

function workLabel(rows: readonly Component[]): string {
  let tools = 0;
  let updates = 0;
  let thoughts = 0;
  for (const row of rows) {
    if (tool(row)) tools++;
    for (const block of messageRows(assistant(row)?.lastMessage)) {
      if (block.name === "update") updates++;
      else thoughts++;
    }
  }
  return [
    tools ? `${tools} ${tools === 1 ? "tool" : "tools"}` : "",
    updates ? `${updates} ${updates === 1 ? "update" : "updates"}` : "",
    thoughts ? `${thoughts} ${thoughts === 1 ? "thought" : "thoughts"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

type View = { active: number; updates: WeakSet<Component>; refresh: () => void };

function renderAssistant(
  row: Component,
  a: AssistantView,
  width: number,
  theme: Theme,
  view: View,
) {
  const { contentContainer: container, lastMessage: message, outputPad } = a;
  if (!isHost(container, Container) || typeof outputPad !== "number") return row.render(width);
  const original = container.children;
  const children = original.filter((child) => !isHost(child, Spacer));
  const blocks = messageRows(message);
  if (
    children.length !== blocks.length ||
    !children.every((child, i) =>
      blocks[i].name === "thinking" ? isHost(child, MouseRegion) : isHost(child, Markdown),
    )
  )
    return row.render(width);
  // A live text block may be the final answer. Keep it native until Pi knows it leads to tools.
  const hasCalls = message?.content.some((part) => part.type === "toolCall");
  container.children = children.map((child, i) => {
    const { name, text, start, end } = blocks[i];
    if (name === "update" && a.isStreaming && !hasCalls) return child;
    const args = theme.fg("muted", shortDescription(text, { oneLine: true, limit: 300 }));
    const status = a.isStreaming && view.active >= start && view.active <= end ? "running" : "ok";
    const header = summaryRow(() => ({ status, name, args }), "  └─ ", outputPad, theme).render(
      width,
    )[0];
    const nativeThinking = isHost(child, MouseRegion);
    const nativeBody = nativeThinking ? hostShape<{ child?: Component }>(child).child : undefined;
    if (nativeThinking && !nativeBody) return child;
    const open = nativeThinking ? !isHost(nativeBody, Text) : view.updates.has(child);
    return new MouseRegion(
      {
        render: () => (open ? [header, ...child.render(width)] : [header]),
        invalidate: () => child.invalidate(),
      },
      (event) => {
        if (event.type !== "click" || event.button !== "left") return;
        if (nativeThinking) {
          return child.handleMouse({
            ...event,
            y: Math.max(0, event.y - 1),
            height: Math.max(1, event.height - 1),
          });
        }
        if (open) view.updates.delete(child);
        else view.updates.add(child);
        view.refresh();
        return { handled: true };
      },
    );
  });
  try {
    return row.render(width);
  } finally {
    container.children = original;
  }
}

function denseRow(row: Component, theme: Theme, view: View): Component {
  let top = 0;
  let height = 0;
  return {
    render(width) {
      const a = assistant(row);
      const lines = a ? renderAssistant(row, a, width, theme, view) : row.render(width);
      height = lines.length;
      top = 0;
      let end = height;
      const blank = (line: string) => !stripTerminalSequences(line).trim();
      while (top < end && blank(lines[top])) top++;
      while (end > top && blank(lines[end - 1])) end--;
      return lines.slice(top, end);
    },
    invalidate: () => row.invalidate(),
    handleMouse: (event) => row.handleMouse?.({ ...event, y: event.y + top, height }),
  };
}

function chatContainer(tui: TUI): Container | undefined {
  if (tui.mode !== "fullscreen") return;
  // At session_start Pi has mounted the fullscreen layout, but it may not have painted it yet.
  const host = hostShape<{ getMountedRoots?: () => readonly Component[] }>(tui);
  const root = host.getMountedRoots?.()[0];
  if (!isHost(root, VStack)) return;
  const transcript = root.children[0];
  if (!isHost(transcript, ScrollView)) return;
  const document = transcript.children[0];
  if (!isHost(document, Container) || document.children.length !== 3) return;
  const chat = document.children[2];
  if (isHost(chat, Container)) return chat;
}

/** The experiment owns grouping only after it finds fullscreen Pi's transcript container. */
export function bindActivityTranscript(pi: Pick<ExtensionAPI, "on">): () => boolean {
  const widget = "pi-env-activity-transcript";
  let detach: (() => void) | undefined;
  let available = () => false;
  const view: View = { active: -1, updates: new WeakSet(), refresh() {} };
  const reset = () => {
    view.active = -1;
  };
  pi.on("message_start", reset);
  pi.on("message_end", reset);
  pi.on("message_update", ({ assistantMessageEvent: event }) => {
    switch (event.type) {
      case "thinking_start":
      case "thinking_delta":
      case "text_start":
      case "text_delta":
        view.active = event.contentIndex;
        break;
      case "thinking_end":
      case "text_end":
        reset();
        break;
    }
  });
  pi.on("session_start", (_event, ctx) => {
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget(widget, (tui, theme) => {
      const chat = chatContainer(tui);
      if (!chat || detach) return new Container();
      const nativeRender = chat.render;
      const opened = new WeakSet<Component>();
      const denseRows = new WeakMap<Component, Component>();
      view.refresh = () => tui.requestRender();
      const show = (row: Component) => {
        const a = assistant(row);
        const t = tool(row);
        if (
          !(t && !hasImages(t)) &&
          !(a && (a.isStreaming || a.lastMessage?.stopReason === "toolUse"))
        )
          return row;
        const current = denseRows.get(row);
        if (current) return current;
        const dense = denseRow(row, theme, view);
        denseRows.set(row, dense);
        return dense;
      };
      let enabled = true;
      const render: Container["render"] = (width) => {
        if (!enabled || tui.mode !== "fullscreen" || ctx.ui.getToolsExpanded())
          return nativeRender.call(chat, width);
        const native = chat.children;
        try {
          chat.children = projectActivity(
            native,
            kind,
            (rows) => {
              const label = workLabel(rows);
              if (!label) return rows.map(show);
              const key = rows[0];
              const open = opened.has(key);
              const toggle = new MouseRegion(
                {
                  render: (columns) => [
                    theme.fg(
                      "accent",
                      truncateToWidth(`   ${open ? "▾" : "▸"} Work · ${label}`, columns),
                    ),
                  ],
                  invalidate() {},
                },
                (event) => {
                  if (event.type !== "click" || event.button !== "left") return;
                  if (open) opened.delete(key);
                  else opened.add(key);
                  view.refresh();
                  return { handled: true };
                },
              );
              return open ? [toggle, ...rows.map(show)] : [toggle];
            },
            show,
          );
          return nativeRender.call(chat, width);
        } catch {
          chat.children = native;
          return nativeRender.call(chat, width);
        } finally {
          chat.children = native;
        }
      };
      chat.render = render;
      available = () => enabled && tui.mode === "fullscreen";
      detach = () => {
        enabled = false;
        if (chat.render === render) chat.render = nativeRender;
        available = () => false;
      };
      return new Container();
    });
  });
  pi.on("session_shutdown", () => {
    detach?.();
    detach = undefined;
    reset();
  });
  return () => available();
}
