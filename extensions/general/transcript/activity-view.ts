import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  MouseRegion,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { shortDescription } from "../../_shared/tool-render";
import {
  planActivity,
  type ActivityKind,
  type ActivityRow,
  type WorkCounts,
} from "./activity-plan";
import {
  assistant,
  assistantLayout,
  attachActivityHost,
  renderWithChildren,
  startsRequest,
  tool,
  type AssistantView,
  type NativeBlock,
  type ToolView,
} from "./pi-host";
import { ROOT_BRANCH, summaryRow } from "./row";
import type { SessionView } from "./session-view";

function hasImages(view: ToolView): boolean {
  return view.result?.content.some((part) => part.type === "image") ?? false;
}

function assistantKind(a: AssistantView): ActivityKind {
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

type NativeRow = { key: Component; display: () => Component };
type AssistantLayout = NonNullable<ReturnType<typeof assistantLayout>>;

function countWork(layout: AssistantLayout): WorkCounts {
  const counts = { updates: 0, thoughts: 0 };
  for (const block of layout.blocks) {
    if (block.name === "update") counts.updates++;
    else counts.thoughts++;
  }
  return counts;
}

type View = { active: number; disclosed: WeakSet<Component>; refresh: () => void };

// A rebuilt native layout has new block identities. Theme and viewport width stay out of the cache.
const settledPreviews = new WeakMap<NativeBlock, string>();

function blockPreview(block: NativeBlock, streaming: boolean | undefined): string {
  const cached = settledPreviews.get(block);
  if (cached !== undefined) return cached;
  const { name, text } = block;
  const plain = name === "thinking" ? text.replace(/\*\*([^*\r\n]+)\*\*/gu, "$1") : text;
  const preview = shortDescription(plain, { oneLine: true, limit: 300 });
  if (!streaming) settledPreviews.set(block, preview);
  return preview;
}

function compactBlock(
  block: NativeBlock,
  streaming: boolean | undefined,
  outputPad: number,
  theme: Theme,
  view: View,
): Component {
  const { name, start, end, child, thinking } = block;
  const args = theme.fg("muted", blockPreview(block, streaming));
  const status = streaming && view.active >= start && view.active <= end ? "running" : "ok";
  const header = summaryRow(() => ({ status, name, args }), ROOT_BRANCH, outputPad, theme);
  // Native thinking may already contain Markdown. Compact disclosure need not change Pi's setting.
  const key = thinking?.body ?? child;
  const open = thinking?.nativeDisclosure ? !thinking.folded : view.disclosed.has(key);
  return new MouseRegion(
    {
      render: (width) =>
        open ? [...header.render(width), ...child.render(width)] : header.render(width),
      invalidate: () => child.invalidate(),
    },
    (event) => {
      if (event.type !== "click" || event.button !== "left") return;
      if (thinking?.nativeDisclosure) {
        return child.handleMouse?.({
          ...event,
          y: Math.max(0, event.y - 1),
          height: Math.max(1, event.height - 1),
        });
      }
      if (open) view.disclosed.delete(key);
      else view.disclosed.add(key);
      view.refresh();
      return { handled: true };
    },
  );
}

function renderAssistant(
  row: Component,
  a: AssistantView,
  layout: AssistantLayout,
  width: number,
  theme: Theme,
  view: View,
) {
  // A live text block may be the final answer. Keep it native until Pi knows it leads to tools.
  const hasCalls = a.lastMessage?.content.some((part) => part.type === "toolCall");
  const children = layout.blocks.map((block) =>
    block.name === "update" && a.isStreaming && !hasCalls
      ? block.child
      : compactBlock(block, a.isStreaming, layout.outputPad, theme, view),
  );
  return renderWithChildren(layout.container, children, () => row.render(width));
}

function splitAnswer(
  row: Component,
  layout: AssistantLayout,
  theme: Theme,
  view: View,
): ActivityRow<NativeRow>[] | undefined {
  const { blocks, container, outputPad } = layout;
  const firstProse = blocks.findIndex((block) => block.name === "update");
  // Do not move later thinking ahead of visible prose in an interleaved answer.
  if (firstProse < 1 || blocks.slice(firstProse).some((block) => block.name === "thinking")) return;
  const displayThoughts = () => {
    const thoughts = new Container();
    for (const block of blocks.slice(0, firstProse)) {
      thoughts.addChild(compactBlock(block, false, outputPad, theme, view));
    }
    return thoughts;
  };
  const prose = container.children.slice(blocks[firstProse].slot);
  return [
    { kind: "work", row: { key: row, display: displayThoughts }, counts: { thoughts: firstProse } },
    {
      kind: "answer",
      row: {
        key: row,
        display: () => ({
          render: (width) => renderWithChildren(container, prose, () => row.render(width)),
          invalidate: () => row.invalidate(),
          handleMouse: (event) => row.handleMouse?.(event),
        }),
      },
    },
  ];
}

function denseRow(row: Component, paint = (width: number) => row.render(width)): Component {
  let top = 0;
  let height = 0;
  return {
    render(width) {
      const lines = paint(width);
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
export function bindActivityTranscript(
  pi: Pick<ExtensionAPI, "on">,
  sessionView: SessionView,
): () => boolean {
  const widget = "pi-env-activity-transcript";
  type Binding = { host: NonNullable<ReturnType<typeof attachActivityHost>>; view: View };
  let current: Binding | undefined;
  const release = (binding = current) => {
    if (!binding) return;
    binding.host.detach();
    if (current === binding) current = undefined;
  };
  const reset = () => {
    if (current) current.view.active = -1;
  };
  pi.on("message_start", reset);
  pi.on("message_end", reset);
  pi.on("message_update", ({ assistantMessageEvent: event }) => {
    if (!current) return;
    switch (event.type) {
      case "thinking_start":
      case "thinking_delta":
      case "text_start":
      case "text_delta":
        current.view.active = event.contentIndex;
        break;
      case "thinking_end":
      case "text_end":
        reset();
        break;
    }
  });
  pi.on("session_start", (_event, ctx) => {
    release();
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget(widget, (tui, theme) => {
      const opened = new WeakSet<Component>();
      const denseTools = new WeakMap<Component, Component>();
      const view: View = {
        active: -1,
        disclosed: new WeakSet(),
        refresh: () => tui.requestRender(),
      };
      const showTool = (row: Component) => {
        const existing = denseTools.get(row);
        if (existing) return existing;
        const dense = denseRow(row);
        denseTools.set(row, dense);
        return dense;
      };
      const host = attachActivityHost(
        tui,
        () => !sessionView.toolsExpanded(),
        (native) => {
          const gutter = sessionView.settings().outputPad === 0 ? "" : " ";
          const activity = native.flatMap((row): ActivityRow<NativeRow>[] => {
            const entry = { key: row, display: () => row };
            if (startsRequest(row)) return [{ kind: "user", row: entry }];
            const a = assistant(row);
            if (a) {
              const type = assistantKind(a);
              if (type === "interrupted" && !a.isStreaming) return [{ kind: type, row: entry }];
              const layout = assistantLayout(a);
              if (!layout) return [{ kind: type === "work" ? "boundary" : type, row: entry }];
              if (type === "answer")
                return splitAnswer(row, layout, theme, view) ?? [{ kind: type, row: entry }];
              entry.display = () =>
                denseRow(row, (width) => renderAssistant(row, a, layout, width, theme, view));
              return type === "work"
                ? [{ kind: type, row: entry, counts: countWork(layout) }]
                : [{ kind: type, row: entry }];
            }
            const t = tool(row);
            if (!t || hasImages(t)) return [{ kind: "boundary", row: entry }];
            entry.display = () => showTool(row);
            return t.result && !t.isPartial
              ? [
                  {
                    kind: "work",
                    row: entry,
                    counts: { tools: 1, failed: Number(t.result.isError === true) },
                  },
                ]
              : [{ kind: "boundary", row: entry }];
          });
          return planActivity(activity).flatMap((slot) => {
            if (slot.kind === "row") return [slot.row.display()];
            const key = slot.rows[0].key;
            const open = opened.has(key);
            const toggle = new MouseRegion(
              {
                render: (width) => [
                  theme.fg(
                    "accent",
                    truncateToWidth(`${gutter}${open ? "▾" : "▸"} agent · ${slot.summary}`, width),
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
            return open ? [toggle, ...slot.rows.map((row) => row.display())] : [toggle];
          });
        },
      );
      if (!host) return new Container();
      const binding = { host, view };
      current = binding;
      return Object.assign(new Container(), { dispose: () => release(binding) });
    });
  });
  pi.on("session_shutdown", () => release());
  return () => current?.host.isPainting() === true;
}
