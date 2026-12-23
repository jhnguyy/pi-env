import { stripTerminalSequences, type Component, type ScrollView } from "@earendil-works/pi-tui";

export type ReadingSpan = { owner: Component; index: number; start: number; height: number };
type NativeAnchor = { path: readonly number[] };
export type ReflowLayout = {
  height: number;
  children: readonly Component[];
  anchorAt(row: number): NativeAnchor | undefined;
  rowOf(anchor: NativeAnchor): number | undefined;
};
type ProsePaint = { width: number; spans: readonly ReadingSpan[]; reflow?: ReflowLayout };
type ReadingLayout = { prose: ProsePaint; documentStart: number };
type ChatAnchor = { component: Component; native: NativeAnchor };
type ResizePin = { anchor: ChatAnchor; top: number };

function chatAnchor(layout: ReadingLayout | undefined, top: number): ChatAnchor | undefined {
  const reflow = layout?.prose.reflow;
  if (!layout || !reflow) return;
  const row = top - layout.documentStart;
  if (row < 0 || row >= reflow.height) return;
  const native = reflow.anchorAt(row);
  const component = native && reflow.children[native.path[0]];
  if (component) return { component, native };
}

function rowOfChatAnchor(layout: ReflowLayout | undefined, { component, native }: ChatAnchor) {
  if (!layout) return;
  if (layout.children[native.path[0]] === component) return layout.rowOf(native);

  // A fold in the resize frame can move the projected component without replacing it.
  const moved = layout.children.indexOf(component);
  if (moved >= 0 && layout.children.lastIndexOf(component) === moved) {
    return layout.rowOf({ ...native, path: [moved, ...native.path.slice(1)] });
  }
}

function sameReadingLayout(
  previous: ReadingLayout | undefined,
  prose: ProsePaint | undefined,
  documentStart: number,
): boolean {
  if (!previous) return !prose;
  return previous.prose === prose && previous.documentStart === documentStart;
}

function readingTop(
  previous: ReadingLayout | undefined,
  next: ReadingLayout | undefined,
  top: number,
): number {
  if (!previous || !next) return top;
  const local = top - previous.documentStart;
  const from = previous.prose.spans.find(
    ({ start, height }) => start <= local && local < start + height,
  );
  if (!from) return top;
  const within = local - from.start;
  const to = next.prose.spans.find(
    ({ owner, index, height }) => owner === from.owner && index === from.index && within < height,
  );
  return to ? next.documentStart + to.start + within : top;
}

/** Hold the current top after a fold without letting the reader scroll farther past the end. */
export function attachTranscriptScroll(scroll: ScrollView, requestRender: () => void) {
  const { scrollToEnd, updateLayout } = scroll;
  let resume = false;
  let trailingBlanks = 0;
  let measuredSpace = 0;
  let paintedSpace = 0;
  let prose: ProsePaint | undefined;
  let chatHeight = 0;
  let lastReadingLayout: ReadingLayout | undefined;
  let resizePin: ResizePin | undefined;

  scroll.scrollToEnd = () => {
    resume = true;
    resizePin = undefined;
    scrollToEnd.call(scroll);
    requestRender();
  };

  const rememberReadingLayout = (layout: ReadingLayout | undefined) => {
    if (
      lastReadingLayout?.prose.reflow !== layout?.prose.reflow ||
      lastReadingLayout?.documentStart !== layout?.documentStart
    ) {
      resizePin = undefined;
    }
    lastReadingLayout = layout;
  };

  const updateSameWidthLayout: ScrollView["updateLayout"] = (content, height, render) => {
    const realHeight = content - paintedSpace;
    const lastLine = realHeight - trailingBlanks - 1;
    const naturalTop = Math.max(0, realHeight - height);
    const following = scroll.isFollowingEnd;
    const documentStart = realHeight - chatHeight;
    let top = scroll.scrollTop;
    if (!sameReadingLayout(lastReadingLayout, prose, documentStart)) {
      const layout = prose ? { prose, documentStart } : undefined;
      if (!following && !resume) top = readingTop(lastReadingLayout, layout, top);
      rememberReadingLayout(layout);
    }
    // If a large fold removed the anchor, recover the last page, not just its final line.
    const keepTop = !resume && (top < lastLine || (top === lastLine && !following));
    const extra = keepTop && top > naturalTop ? top + height - realHeight : 0;
    resume = false;

    // Correct the range before Pi positions the document, then match the rendered extent
    // for the scrollbar on repaint. The extra range only reaches the held position.
    updateLayout.call(scroll, realHeight + extra, height, render);
    if (!following && (scroll.scrollTop !== top || scroll.isFollowingEnd)) {
      scroll.scrollTo(top, { disableFollow: true });
    }
    measuredSpace = extra;
    if (paintedSpace !== extra) requestRender();
  };

  const widthChanged = (next: ProsePaint | undefined) =>
    next !== undefined &&
    lastReadingLayout !== undefined &&
    next.width !== lastReadingLayout.prose.width;

  const updateResizedLayout = (
    next: ProsePaint,
    content: number,
    height: number,
    render: () => void,
  ) => {
    const top = scroll.scrollTop;
    // Pi sees the overridden chat renderer as one leaf. Use its original child layout
    // to anchor within a projected row, independently of the scroll view's padding.
    const anchor = scroll.isFollowingEnd
      ? undefined
      : resizePin?.top === top
        ? resizePin.anchor
        : chatAnchor(lastReadingLayout, top);
    const row = anchor && rowOfChatAnchor(next.reflow, anchor);
    const documentStart = content - chatHeight;
    lastReadingLayout = { prose: next, documentStart };
    resume = false;
    measuredSpace = 0;
    updateLayout.call(scroll, content, height, render);
    resizePin = undefined;
    if (anchor && row !== undefined) {
      scroll.scrollTo(documentStart + row, { disableFollow: true });
      resizePin = { anchor, top: scroll.scrollTop };
    }
  };

  scroll.updateLayout = (content, height, render) => {
    if (resizePin && resizePin.top !== scroll.scrollTop) resizePin = undefined;
    if (prose && widthChanged(prose)) updateResizedLayout(prose, content, height, render);
    else updateSameWidthLayout(content, height, render);
  };

  return {
    paint(lines: readonly string[], nextProse?: ProsePaint): readonly string[] {
      prose = nextProse;
      chatHeight = lines.length;
      trailingBlanks = 0;
      while (
        trailingBlanks < lines.length &&
        !stripTerminalSequences(lines[lines.length - 1 - trailingBlanks]).trim()
      )
        trailingBlanks++;
      // Don't carry a fold's extra scroll range into Pi's resize layout.
      paintedSpace = widthChanged(nextProse) ? 0 : measuredSpace;
      return paintedSpace ? [...lines, ...Array<string>(paintedSpace).fill("")] : lines;
    },
    detach() {
      scroll.scrollToEnd = scrollToEnd;
      scroll.updateLayout = updateLayout;
    },
  };
}
