import {
  AssistantMessageComponent,
  SkillInvocationMessageComponent,
  ToolExecutionComponent,
  UserMessageComponent,
  type MessageEndEvent,
} from "@earendil-works/pi-coding-agent";
import {
  Container,
  Markdown,
  MouseRegion,
  ScrollView,
  Spacer,
  Text,
  type Component,
  type TUI,
} from "@earendil-works/pi-tui";
import { attachTranscriptScroll, type ReadingSpan, type ReflowLayout } from "./transcript-scroll";

type Assistant = Extract<MessageEndEvent["message"], { role: "assistant" }>;

// Private Pi shapes. Keep host discovery and projection fallback at this boundary.
export type AssistantView = {
  lastMessage?: Assistant;
  isStreaming?: boolean;
  contentContainer?: Container;
  outputPad?: number;
  hideThinkingBlock?: boolean;
  hiddenThinkingLabel?: string;
  thinkingVisibilityOverrides?: ReadonlyMap<number, boolean>;
};
export type ToolView = {
  result?: { isError?: boolean; content: readonly { type: string }[] };
  isPartial?: boolean;
  expanded?: boolean;
  toolCallId?: string;
};

type Block = { text: string; start: number; end: number } & (
  | { name: "update" }
  | { name: "thinking"; run: number }
);
export type NativeBlock = Block & {
  child: Component;
  slot: number;
  thinking?: { body: Component; folded: boolean; nativeDisclosure: boolean };
};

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

export function assistant(row: Component): AssistantView | undefined {
  return isHost(row, AssistantMessageComponent) ? hostShape<AssistantView>(row) : undefined;
}

export function tool(row: Component): ToolView | undefined {
  return isHost(row, ToolExecutionComponent) ? hostShape<ToolView>(row) : undefined;
}

export function startsRequest(row: Component): boolean {
  return isHost(row, UserMessageComponent) || isHost(row, SkillInvocationMessageComponent);
}

function messageRows(message?: Assistant): Block[] {
  if (!message) return [];
  const result: Block[] = [];
  let run = 0;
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
    if (parts.length)
      result.push({ name: "thinking", text: parts.join(" "), start, end: i, run: run++ });
  }
  return result;
}

function thinkingView(child: Component, hideThinkingBlock?: boolean, override?: boolean) {
  if (!isHost(child, MouseRegion)) return;
  const body = hostShape<{ child?: Component }>(child).child;
  if (!body) return;
  const folded = isHost(body, Text);
  return {
    body,
    folded,
    nativeDisclosure: folded || hideThinkingBlock === true || override !== undefined,
  };
}

type AssistantLayout = { container: Container; outputPad: number; blocks: NativeBlock[] };
const settledLayouts = new WeakMap<
  Container,
  {
    children: Component[];
    message: Assistant | undefined;
    layout: AssistantLayout;
  }
>();

export function assistantLayout(assistant: AssistantView): AssistantLayout | undefined {
  const { contentContainer: container, lastMessage, outputPad, isStreaming } = assistant;
  if (!isHost(container, Container) || typeof outputPad !== "number") return;
  if (isStreaming) return readAssistantLayout(container, outputPad, assistant);

  // Pi replaces the native child list on message, visibility, and layout changes.
  const children = container.children;
  const cached = settledLayouts.get(container);
  if (
    cached?.children === children &&
    cached.message === lastMessage &&
    cached.layout.outputPad === outputPad
  ) {
    return cached.layout;
  }
  const layout = readAssistantLayout(container, outputPad, assistant);
  if (layout) settledLayouts.set(container, { children, message: lastMessage, layout });
  return layout;
}

function readAssistantLayout(
  container: Container,
  outputPad: number,
  {
    lastMessage,
    hideThinkingBlock,
    hiddenThinkingLabel,
    thinkingVisibilityOverrides,
  }: AssistantView,
): AssistantLayout | undefined {
  const source = messageRows(lastMessage);
  // Pi creates no child for a collapsed thinking run with a blank label.
  const visible =
    typeof hiddenThinkingLabel === "string" && !hiddenThinkingLabel.trim()
      ? source.filter(
          (block) =>
            block.name !== "thinking" ||
            !(thinkingVisibilityOverrides?.get(block.run) ?? hideThinkingBlock),
        )
      : source;
  const blocks: NativeBlock[] = [];
  for (const [index, child] of container.children.entries()) {
    if (isHost(child, Spacer)) continue;
    const block = visible[blocks.length];
    if (!block) return;
    const slot = isHost(container.children[index - 1], Spacer) ? index - 1 : index;
    if (block.name === "thinking") {
      const thinking = thinkingView(
        child,
        hideThinkingBlock,
        thinkingVisibilityOverrides?.get(block.run),
      );
      if (!thinking) return;
      blocks.push({ ...block, child, slot, thinking });
    } else {
      if (!isHost(child, Markdown)) return;
      blocks.push({ ...block, child, slot });
    }
  }
  if (blocks.length === visible.length) return { container, outputPad, blocks };
}

/** Pi caches the painted child layout for mouse dispatch. Restore the underlying tree, not that cache. */
export function renderWithChildren(
  container: Container,
  children: Component[],
  paint: () => readonly string[],
): readonly string[] {
  const original = container.children;
  container.children = children;
  try {
    return paint();
  } finally {
    container.children = original;
  }
}

function chatContainer(tui: TUI): Container | undefined {
  // Pi remounts the same document when switching between regular and fullscreen modes.
  const [document] = tui.children;
  if (!isHost(document, Container) || document.children.length !== 3) return;
  const chat = document.children[2];
  if (isHost(chat, Container)) return chat;
}

function transcriptScrollView(tui: TUI): ScrollView | undefined {
  const view = hostShape<{ getPrimaryScrollView?: () => unknown }>(tui).getPrimaryScrollView?.();
  return isHost(view, ScrollView) ? view : undefined;
}

export function pinTranscriptViewport(tui: TUI): void {
  if (tui.mode !== "fullscreen") return;
  const scroll = transcriptScrollView(tui);
  scroll?.scrollTo(scroll.scrollTop, { disableFollow: true });
}

export type ProseSource =
  | {
      owner: Component;
      index: number;
      block: Component;
      height: (block: Component) => number | undefined;
    }
  | { owner: Component; container: Container };

export type ActivityFrame = {
  rows: Component[];
  prose: ReadonlyMap<Component, ProseSource>;
};

type PaintedEntry =
  | { kind: "lines"; lines: readonly string[] }
  | { kind: "nested"; childLines: { height: number } };

type PaintedChildren = ReflowLayout & {
  width: number;
  entries: readonly PaintedEntry[];
};

function paintedChildren(container: Container, width: number): PaintedChildren | undefined {
  const layout = hostShape<{ childLines?: PaintedChildren }>(container).childLines;
  if (
    layout?.width === width &&
    typeof layout.height === "number" &&
    typeof layout.anchorAt === "function" &&
    typeof layout.rowOf === "function" &&
    Array.isArray(layout.children) &&
    Array.isArray(layout.entries) &&
    layout.entries.length === layout.children.length
  )
    return layout;
}

function paintedHeight(entry: PaintedEntry): number {
  return entry.kind === "nested" ? entry.childLines.height : entry.lines.length;
}

function textBlockIndices(owner: Component): number[] | undefined {
  const message = assistant(owner)?.lastMessage;
  if (!message) return;
  const indices: number[] = [];
  for (let i = 0; i < message.content.length; i++) {
    const block = message.content[i];
    if (block.type === "text" && block.text.trim()) indices.push(i);
  }
  return indices;
}

function appendProseSpans(
  spans: ReadingSpan[],
  source: ProseSource,
  top: number,
  end: number,
  width: number,
): void {
  if ("block" in source) {
    const height = source.height(source.block) ?? 0;
    if (height && height <= end - top)
      spans.push({ owner: source.owner, index: source.index, start: end - height, height });
    return;
  }
  const layout = paintedChildren(source.container, width);
  if (!layout || layout.height > end - top) return;
  const indices = textBlockIndices(source.owner);
  let start = end - layout.height;
  let proseIndex = 0;
  for (const [i, block] of layout.children.entries()) {
    const height = paintedHeight(layout.entries[i]);
    if (isHost(block, Markdown)) {
      const index = indices?.[proseIndex] ?? proseIndex;
      proseIndex++;
      if (height) spans.push({ owner: source.owner, index, start, height });
    }
    start += height;
  }
}

function paintedProse(
  layout: PaintedChildren | undefined,
  width: number,
  prose: ActivityFrame["prose"],
): ReadingSpan[] {
  const spans: ReadingSpan[] = [];
  if (!layout) return spans;
  let top = 0;
  for (const [i, row] of layout.children.entries()) {
    const end = top + paintedHeight(layout.entries[i]);
    const source = prose.get(row);
    if (source) appendProseSpans(spans, source, top, end, width);
    top = end;
  }
  return spans;
}

export function attachActivityHost(
  tui: TUI,
  project: (rows: readonly Component[]) => ActivityFrame,
  leaveFullscreen: () => void,
) {
  const chat = chatContainer(tui);
  if (!chat) return;
  const nativeRender = chat.render;
  let attached = true;
  let painting = false;
  let viewport: ReturnType<typeof attachTranscriptScroll> | undefined;
  const releaseScroll = () => {
    viewport?.detach();
    viewport = undefined;
  };
  const attachScroll = () => {
    if (viewport || !attached || tui.mode !== "fullscreen") return;
    const scroll = transcriptScrollView(tui);
    if (scroll && scroll.children[0] === tui.children[0] && scroll.viewportHeight > 0)
      viewport = attachTranscriptScroll(scroll, () => tui.requestRender());
  };
  const detach = () => {
    attached = false;
    releaseScroll();
    if (chat.render === render) chat.render = nativeRender;
  };
  const render: Container["render"] = (width) => {
    const paint = () => nativeRender.call(chat, width);
    if (!attached) return paint();
    if (tui.mode !== "fullscreen") {
      releaseScroll();
      leaveFullscreen();
      return paint();
    }
    try {
      const { rows, prose } = project(chat.children);
      painting = true;
      const lines = renderWithChildren(chat, rows, paint);
      if (!viewport) {
        attachScroll();
        // Pi publishes the primary viewport after the document's first layout.
        if (!viewport) queueMicrotask(attachScroll);
      }
      if (!viewport) return lines;
      const reflow = paintedChildren(chat, width);
      return viewport.paint(lines, { width, reflow, spans: paintedProse(reflow, width, prose) });
    } catch {
      // The retry is a native frame, so stock tool grouping must be available again.
      painting = false;
      detach();
      return paint();
    } finally {
      painting = false;
    }
  };
  chat.render = render;
  return { isPainting: () => painting, detach };
}
