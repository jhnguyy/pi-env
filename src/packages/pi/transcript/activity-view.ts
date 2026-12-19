import type { ExtensionAPI, Theme } from "@earendil-works/pi-coding-agent";
import {
  Container,
  MouseRegion,
  stripTerminalSequences,
  truncateToWidth,
  type Component,
} from "@earendil-works/pi-tui";
import { displayToolTextLines, shortDescription } from "../tool-rendering/tool-render";
import { planActivity, type ActivityKind, type ActivityRow } from "./activity-plan";
import { LivePanel, type PanelPreview } from "./live-panel";
import type { LiveToolTail } from "./live-tool-tail";
import { PANEL_INSET, insetComponent } from "./panel";
import {
  assistant,
  assistantLayout,
  attachActivityHost,
  pinTranscriptViewport,
  renderWithChildren,
  startsRequest,
  tool,
  type AssistantView,
  type NativeBlock,
  type ProseSource,
  type ToolView,
} from "./pi-host";
import { disclosureMarker, summaryRow } from "./row";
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

type NativeRow = {
  key: Component;
  blockIndex?: number;
  display: () => Component;
  proseContainer?: Container;
  // An expanded owner keeps its position in the handoff order but needs no second panel.
  preview?: PanelPreview | null;
};
type AssistantLayout = NonNullable<ReturnType<typeof assistantLayout>>;

type View = {
  active: number;
  disclosed: WeakSet<Component>;
  refresh: () => void;
  showThinking: (
    block: NativeBlock,
    streaming: boolean | undefined,
    outputPad: number,
  ) => Component;
};

function thinkingPreview(key: Component, block: NativeBlock, view: View): NativeRow["preview"] {
  if (view.active < block.start || view.active > block.end) return;
  const text = displayToolTextLines(block.text.slice(-4096)).join("\n").trimEnd();
  if (!text) return;
  if (block.thinking?.nativeDisclosure || view.disclosed.has(block.thinking?.body ?? block.child))
    return null;
  return { source: key, label: "Thinking", text };
}

function toolPreview(tool: ToolView, live: LiveToolTail): NativeRow["preview"] {
  if (!tool.isPartial || !tool.toolCallId) return;
  const preview = live.previewFor(tool.toolCallId);
  return preview && tool.expanded ? null : preview;
}

function previewOwner(activity: readonly ActivityRow<NativeRow>[]): NativeRow | undefined {
  for (let i = activity.length - 1; i >= 0; i--) {
    const { kind, row } = activity[i];
    if (kind === "user") break;
    if (row.preview !== undefined) return row;
  }
}

// A rebuilt native layout has new block identities. Theme and viewport width stay out of the cache.
const settledPreviews = new WeakMap<NativeBlock, string>();

function blockPreview(block: NativeBlock, streaming: boolean | undefined): string {
  const cached = settledPreviews.get(block);
  if (cached !== undefined) return cached;
  const plain = block.text.replace(/\*\*([^*\r\n]+)\*\*/gu, "$1");
  const preview = shortDescription(plain, 300);
  if (!streaming) settledPreviews.set(block, preview);
  return preview;
}

function compactThinking(
  block: NativeBlock,
  streaming: boolean | undefined,
  outputPad: number,
  theme: Theme,
  view: View,
): Component {
  const { name, start, end, child, thinking } = block;
  const args = theme.fg("muted", blockPreview(block, streaming));
  const status = streaming && view.active >= start && view.active <= end ? "running" : "ok";
  let open = false;
  const header = summaryRow(
    () => ({ status, name, args, expanded: open }),
    undefined,
    outputPad,
    theme,
  );
  // Native thinking may already contain Markdown. Compact disclosure need not change Pi's setting.
  const key = thinking?.body ?? child;
  const layout = new Container();
  const collapsed = [header];
  const expanded = [header, child];
  return new MouseRegion(
    {
      render(width) {
        open = thinking?.nativeDisclosure ? !thinking.folded : view.disclosed.has(key);
        layout.children = open ? expanded : collapsed;
        return layout.render(width);
      },
      invalidate: () => child.invalidate(),
    },
    (event) => {
      if (event.type !== "click" || event.button !== "left") return;
      if (thinking?.nativeDisclosure) {
        const result = child.handleMouse?.({
          ...event,
          y: Math.max(0, event.y - 1),
          height: Math.max(1, event.height - 1),
        });
        if (result?.handled) view.refresh();
        return result;
      }
      if (open) view.disclosed.delete(key);
      else view.disclosed.add(key);
      view.refresh();
      return { handled: true };
    },
  );
}

function assistantWork(
  row: Component,
  { blocks, outputPad }: Pick<AssistantLayout, "blocks" | "outputPad">,
  streaming: boolean | undefined,
  view: View,
): ActivityRow<NativeRow>[] {
  return blocks.map((block) => {
    if (block.name === "update")
      return {
        kind: "update",
        row: { key: row, blockIndex: block.start, display: () => block.child },
      };
    const thought = {
      key: row,
      blockIndex: block.start,
      display: () => view.showThinking(block, streaming, outputPad),
      preview: streaming ? thinkingPreview(row, block, view) : undefined,
    };
    return streaming
      ? { kind: "interrupted", row: thought }
      : { kind: "work", row: thought, counts: { thoughts: 1 } };
  });
}

function splitAnswer(
  row: Component,
  layout: AssistantLayout,
  view: View,
): ActivityRow<NativeRow>[] | undefined {
  const { blocks, container, outputPad } = layout;
  const firstProse = blocks.findIndex((block) => block.name === "update");
  // Do not move later thinking ahead of visible prose in an interleaved answer.
  if (firstProse < 1 || blocks.slice(firstProse).some((block) => block.name === "thinking")) return;
  const prose = container.children.slice(blocks[firstProse].slot);
  const answer: Component = {
    render: (width) => renderWithChildren(container, prose, () => row.render(width)),
    invalidate: () => row.invalidate(),
    handleMouse: (event) => row.handleMouse?.(event),
  };
  return [
    ...assistantWork(row, { blocks: blocks.slice(0, firstProse), outputPad }, false, view),
    {
      kind: "answer",
      row: { key: row, display: () => answer, proseContainer: container },
    },
  ];
}

const blank = (line: string) => !stripTerminalSequences(line).trim();

type SlotKind = ActivityKind | "fold";

function gapBefore(previous: SlotKind | undefined, next: SlotKind) {
  if (!previous || next === "user") return;
  if (previous === "user" || previous === "fold" || next === "fold" || next === "update") {
    return "section";
  }
  if (previous === "update") return "after-update";
}

function denseTool(row: Component, toolView: ToolView, pinViewport: () => void): Component {
  let top = 0;
  let height = 0;
  let previous: readonly string[] = [];
  return {
    render(width) {
      const lines = row.render(width);
      height = lines.length;
      top = 0;
      let end = height;
      while (top < end && blank(lines[top])) top++;
      // Expanded native boxes own their bottom padding.
      if (!toolView.expanded) while (end > top && blank(lines[end - 1])) end--;
      // Pi's self-framed row adds a spacer in a fresh array even when its content is cached.
      if (end - top === previous.length && previous.every((line, i) => line === lines[top + i])) {
        return previous;
      }
      previous = top === 0 && end === height ? lines : lines.slice(top, end);
      return previous;
    },
    invalidate() {
      previous = [];
      row.invalidate();
    },
    handleMouse(event) {
      const expanded = toolView.expanded;
      const result = row.handleMouse?.({ ...event, y: event.y + top, height });
      if (toolView.expanded !== expanded) pinViewport();
      return result;
    },
  };
}

function observeLines(row: Component, observe: (lines: readonly string[]) => void): Component {
  return {
    render(width) {
      const lines = row.render(width);
      observe(lines);
      return lines;
    },
    invalidate: () => row.invalidate(),
    handleMouse: (event) => row.handleMouse?.(event),
  };
}

function withLeadingSpace(
  row: Component,
  padding: (width: number, lines: readonly string[]) => number,
): Component {
  let offset = 0;
  let cached: { source: readonly string[]; lines: readonly string[]; offset: number } | undefined;
  return {
    render(width) {
      const lines = row.render(width);
      offset = padding(width, lines);
      if (!offset) {
        cached = undefined;
        return lines;
      }
      if (cached?.source !== lines || cached.offset !== offset) {
        cached = { source: lines, offset, lines: Array<string>(offset).fill("").concat(lines) };
      }
      return cached.lines;
    },
    invalidate() {
      cached = undefined;
      row.invalidate();
    },
    handleMouse: (event) => {
      if (event.y < offset) return;
      return row.handleMouse?.({ ...event, y: event.y - offset, height: event.height - offset });
    },
  };
}

// Pi reuses its combined lines when child identities and output match. Retain only projected rows.
function retainForPaint<Key, Args extends unknown[]>(
  create: (key: Key, ...args: Args) => Component,
) {
  let previous = new Map<Key, Component>();
  let next = new Map<Key, Component>();
  return {
    get(key: Key, ...args: Args) {
      const component = next.get(key) ?? previous.get(key) ?? create(key, ...args);
      next.set(key, component);
      return component;
    },
    finishFrame() {
      previous.clear();
      [previous, next] = [next, previous];
    },
    clear() {
      previous.clear();
      next.clear();
    },
  };
}

/** Report ownership only while the host paints an activity projection. */
export function bindActivityTranscript(
  pi: Pick<ExtensionAPI, "on">,
  sessionView: SessionView,
  live: LiveToolTail,
): () => boolean {
  const widget = "pi-env-activity-transcript";
  type Binding = {
    host: NonNullable<ReturnType<typeof attachActivityHost>>;
    view: View;
  };
  let current: Binding | undefined;
  const release = (binding = current) => {
    if (!binding) return;
    binding.host.detach();
    if (current === binding) current = undefined;
  };
  const reset = () => {
    if (current) current.view.active = -1;
  };
  pi.on("agent_end", reset);
  pi.on("session_tree", reset);
  pi.on("session_compact", reset);
  pi.on("message_start", reset);
  pi.on("message_end", reset);
  pi.on("message_update", ({ assistantMessageEvent: event }) => {
    if (!current) return;
    switch (event.type) {
      case "thinking_start":
      case "thinking_delta":
        current.view.active = event.contentIndex;
        break;
      case "text_start":
      case "thinking_end":
        reset();
        break;
    }
  });
  pi.on("session_start", (_event, ctx) => {
    release();
    if (ctx.mode !== "tui") return;
    ctx.ui.setWidget(widget, (tui, theme) => {
      // Updates can split one native message into multiple folds.
      const opened = new WeakMap<Component, Set<number | undefined>>();
      let closedWhenExpanded: typeof opened | undefined;
      const assistantRows = new WeakMap<AssistantLayout, ActivityRow<NativeRow>[]>();
      const pinViewport = () => pinTranscriptViewport(tui);
      const denseTools = retainForPaint((row: Component, toolView: ToolView) =>
        denseTool(row, toolView, pinViewport),
      );
      const foldControls = new WeakMap<
        Component,
        Map<number | undefined, { label: string; overrides: typeof opened; toggle: Component }>
      >();
      const precedingUpdate = new WeakMap<Component, Component>();
      const updateMetrics = new WeakMap<Component, { height: number; endsInText: boolean }>();
      const updateHeight = (row: Component) => updateMetrics.get(row)?.height;
      const observedUpdate = retainForPaint((row: Component) =>
        observeLines(row, (lines) => {
          updateMetrics.set(row, {
            height: lines.length,
            endsInText: lines.length > 0 && !blank(lines[lines.length - 1]),
          });
        }),
      );
      const withGap = retainForPaint((row: Component) =>
        withLeadingSpace(row, (_width, lines) => {
          const update = precedingUpdate.get(row);
          // Reuse native spacers and the preceding Markdown row's trailing blank.
          return Number(
            lines.length > 0 &&
              !blank(lines[0]) &&
              (!update || updateMetrics.get(update)?.endsInText === true),
          );
        }),
      );
      const insetFoldRow = retainForPaint((row: Component) => insetComponent(row, 2));
      const thoughts = retainForPaint(compactThinking);
      const wrappers = [denseTools, observedUpdate, withGap, insetFoldRow, thoughts];
      const view: View = {
        active: -1,
        disclosed: new WeakSet(),
        refresh: () => {
          pinViewport();
          tui.requestRender();
        },
        showThinking: (block, streaming, outputPad) =>
          thoughts.get(block, streaming, outputPad, theme, view),
      };
      const panel = new LivePanel(theme, () => Math.min(15, Math.floor(tui.terminal.rows / 2)));
      const previewRow = insetComponent(panel, PANEL_INSET);
      const resetGlobalOverrides = () => {
        closedWhenExpanded = undefined;
      };
      const projectAssistant = (
        row: Component,
        entry: NativeRow,
        a: AssistantView,
      ): ActivityRow<NativeRow>[] => {
        const type = assistantKind(a);
        if (!a.isStreaming) entry.proseContainer = a.contentContainer;
        if (type === "interrupted" && !a.isStreaming) return [{ kind: type, row: entry }];
        const layout = assistantLayout(a);
        if (!layout) return [{ kind: type === "work" ? "boundary" : type, row: entry }];
        if (a.isStreaming) return assistantWork(row, layout, true, view);
        const cached = assistantRows.get(layout);
        if (cached) return cached;
        const rows =
          type === "answer"
            ? (splitAnswer(row, layout, view) ?? [{ kind: type, row: entry }])
            : assistantWork(row, layout, false, view);
        assistantRows.set(layout, rows);
        return rows;
      };
      const foldToggle = (
        overrides: typeof opened,
        { key, blockIndex }: NativeRow,
        label: string,
        overridden: boolean,
      ) => {
        let controls = foldControls.get(key);
        if (!controls) foldControls.set(key, (controls = new Map()));
        const cached = controls.get(blockIndex);
        if (cached?.label === label && cached.overrides === overrides) return cached.toggle;
        const toggle = new MouseRegion(
          {
            render: (width) => [theme.fg("accent", truncateToWidth(label, width))],
            invalidate() {},
          },
          (event) => {
            if (event.type !== "click" || event.button !== "left") return;
            const blocks = overrides.get(key) ?? new Set<number | undefined>();
            if (overridden) blocks.delete(blockIndex);
            else blocks.add(blockIndex);
            overrides.set(key, blocks);
            view.refresh();
            return { handled: true };
          },
        );
        controls.set(blockIndex, { label, overrides, toggle });
        return toggle;
      };
      const rememberProse = (
        prose: Map<Component, ProseSource>,
        header: Component,
        slot: ActivityRow<NativeRow>,
        nativeRow: Component,
      ) => {
        if (slot.kind === "update") {
          prose.set(header, {
            owner: slot.row.key,
            index: slot.row.blockIndex ?? 0,
            block: nativeRow,
            height: updateHeight,
          });
        } else if (slot.row.proseContainer) {
          prose.set(header, { owner: slot.row.key, container: slot.row.proseContainer });
        }
      };
      const project = (native: readonly Component[]) => {
        const expanded = sessionView.toolsExpanded();
        if (!expanded) resetGlobalOverrides();
        const overrides = expanded ? (closedWhenExpanded ??= new WeakMap()) : opened;
        const outputPad = sessionView.settings().outputPad === 0 ? 0 : 1;
        const gutter = " ".repeat(outputPad);
        const activity = native.flatMap((row): ActivityRow<NativeRow>[] => {
          const entry: NativeRow = { key: row, display: () => row };
          if (startsRequest(row)) return [{ kind: "user", row: entry }];
          const a = assistant(row);
          if (a) return projectAssistant(row, entry, a);
          const t = tool(row);
          if (!t) return [{ kind: "boundary", row: entry }];
          entry.preview = toolPreview(t, live);
          if (hasImages(t)) return [{ kind: "boundary", row: entry }];
          entry.display = () => denseTools.get(row, t);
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
        const target = expanded ? undefined : previewOwner(activity);
        const preview = target?.preview ?? undefined;
        panel.set(preview, outputPad);
        const slots = planActivity(activity);
        const prose = new Map<Component, ProseSource>();
        const rows = slots.flatMap((slot, index) => {
          const previous = slots[index - 1];
          const gap = gapBefore(previous?.kind, slot.kind);
          if (slot.kind !== "fold") {
            const nativeRow = slot.row.display();
            const row = slot.kind === "update" ? observedUpdate.get(nativeRow) : nativeRow;
            if (gap === "after-update" && previous?.kind === "update") {
              precedingUpdate.set(row, previous.row.display());
            } else precedingUpdate.delete(row);
            const header = gap ? withGap.get(row) : row;
            rememberProse(prose, header, slot, nativeRow);
            return preview && slot.row === target ? [header, previewRow] : [header];
          }
          const { key, blockIndex } = slot.rows[0];
          const overridden = overrides.get(key)?.has(blockIndex) ?? false;
          const open = expanded !== overridden;
          const label = `${gutter}${disclosureMarker(open)} agent · ${slot.summary}`;
          const toggle = foldToggle(overrides, slot.rows[0], label, overridden);
          const header = gap ? withGap.get(toggle) : toggle;
          return open
            ? [header, ...slot.rows.map((row) => insetFoldRow.get(row.display()))]
            : [header];
        });
        for (const wrapper of wrappers) wrapper.finishFrame();
        return { rows, prose };
      };
      const host = attachActivityHost(tui, project, () => {
        resetGlobalOverrides();
        panel.set(undefined, 0);
        for (const wrapper of wrappers) wrapper.clear();
      });
      if (!host) return new Container();
      const binding = { host, view };
      current = binding;
      return Object.assign(new Container(), { dispose: () => release(binding) });
    });
  });
  pi.on("session_shutdown", () => release());
  return () => current?.host.isPainting() === true;
}
