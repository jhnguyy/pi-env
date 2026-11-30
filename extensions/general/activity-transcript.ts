import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  MouseRegion,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { shortDescription } from "../_shared/tool-render";
import { projectActivity, type ActivityKind } from "./activity-groups";
import {
  assistant,
  assistantLayout,
  attachActivityHost,
  messageRows,
  renderWithChildren,
  startsRequest,
  tool,
  type AssistantView,
  type NativeBlock,
  type ToolView,
} from "./activity-host";
import { ROOT_BRANCH, summaryRow } from "./transcript-row";

function hasImages(view: ToolView): boolean {
  return view.result?.content.some((part) => part.type === "image") ?? false;
}

function kind(row: Component): ActivityKind {
  if (startsRequest(row)) return "user";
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

type ActivityRow = {
  kind: ActivityKind;
  key: Component;
  display: Component;
  /** A slice of an answer contributes only its own thinking blocks. */
  thoughts?: number;
};

function workLabel(rows: readonly ActivityRow[]): string {
  let tools = 0;
  let updates = 0;
  let thoughts = 0;
  for (const row of rows) {
    if (row.thoughts !== undefined) {
      thoughts += row.thoughts;
      continue;
    }
    if (tool(row.key)) tools++;
    for (const block of messageRows(assistant(row.key)?.lastMessage)) {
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

function compactBlock(
  { name, text, start, end, child, folded }: NativeBlock,
  streaming: boolean | undefined,
  outputPad: number,
  theme: Theme,
  view: View,
): Component {
  const args = theme.fg("muted", shortDescription(text, { oneLine: true, limit: 300 }));
  const status = streaming && view.active >= start && view.active <= end ? "running" : "ok";
  const header = summaryRow(() => ({ status, name, args }), ROOT_BRANCH, outputPad, theme);
  const open = name === "thinking" ? !folded : view.updates.has(child);
  return new MouseRegion(
    {
      render: (width) =>
        open ? [...header.render(width), ...child.render(width)] : header.render(width),
      invalidate: () => child.invalidate(),
    },
    (event) => {
      if (event.type !== "click" || event.button !== "left") return;
      if (name === "thinking") {
        return child.handleMouse?.({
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
}

function renderAssistant(
  row: Component,
  a: AssistantView,
  width: number,
  theme: Theme,
  view: View,
) {
  const layout = assistantLayout(a);
  if (!layout) return row.render(width);
  // A live text block may be the final answer. Keep it native until Pi knows it leads to tools.
  const hasCalls = a.lastMessage?.content.some((part) => part.type === "toolCall");
  const children = layout.blocks.map((block) =>
    block.name === "update" && a.isStreaming && !hasCalls
      ? block.child
      : compactBlock(block, a.isStreaming, layout.outputPad, theme, view),
  );
  return renderWithChildren(layout.container, children, () => row.render(width));
}

function splitAnswer(row: Component, theme: Theme, view: View): ActivityRow[] | undefined {
  const a = assistant(row);
  const layout = a && assistantLayout(a);
  if (!layout) return;
  const { blocks, container, outputPad } = layout;
  const firstProse = blocks.findIndex((block) => block.name === "update");
  // Do not move later thinking ahead of visible prose in an interleaved answer.
  if (firstProse < 1 || blocks.slice(firstProse).some((block) => block.name === "thinking")) return;
  const thoughts = new Container();
  for (const block of blocks.slice(0, firstProse)) {
    thoughts.addChild(compactBlock(block, false, outputPad, theme, view));
  }
  const prose = container.children.slice(blocks[firstProse].slot);
  return [
    { kind: "work", key: row, display: thoughts, thoughts: firstProse },
    {
      kind: "answer",
      key: row,
      display: {
        render: (width) => renderWithChildren(container, prose, () => row.render(width)),
        invalidate: () => row.invalidate(),
        handleMouse: (event) => row.handleMouse?.(event),
      },
    },
  ];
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

/** Report ownership only while the host paints an activity projection. */
export function bindActivityTranscript(pi: Pick<ExtensionAPI, "on">): () => boolean {
  const widget = "pi-env-activity-transcript";
  let host: ReturnType<typeof attachActivityHost>;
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
      if (host) return new Container();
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
      host = attachActivityHost(
        tui,
        () => !ctx.ui.getToolsExpanded(),
        (native) => {
          const activity = native.flatMap((row): ActivityRow[] => {
            const type = kind(row);
            return (
              (type === "answer" ? splitAnswer(row, theme, view) : undefined) ?? [
                { kind: type, key: row, display: show(row) },
              ]
            );
          });
          const display = (row: ActivityRow) => row.display;
          return projectActivity(
            activity,
            (row) => row.kind,
            (rows) => {
              const label = workLabel(rows);
              if (!label) return rows.map(display);
              const key = rows[0].key;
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
              return open ? [toggle, ...rows.map(display)] : [toggle];
            },
            display,
          );
        },
      );
      return new Container();
    });
  });
  pi.on("session_shutdown", () => {
    host?.detach();
    host = undefined;
    reset();
  });
  return () => host?.isPainting() === true;
}
