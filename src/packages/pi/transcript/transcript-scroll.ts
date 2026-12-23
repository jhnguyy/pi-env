import { stripTerminalSequences, type Component, type ScrollView } from "@earendil-works/pi-tui";

export type ReadingSpan = { owner: Component; index: number; start: number; height: number };
type ProsePaint = { width: number; spans: readonly ReadingSpan[] };
type ReadingLayout = { prose: ProsePaint; documentStart: number };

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

  scroll.scrollToEnd = () => {
    resume = true;
    scrollToEnd.call(scroll);
    requestRender();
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
      lastReadingLayout = layout;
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

  scroll.updateLayout = (content, height, render) => {
    if (prose && widthChanged(prose)) {
      lastReadingLayout = { prose, documentStart: content - chatHeight };
      resume = false;
      measuredSpace = 0;
      updateLayout.call(scroll, content, height, render);
    } else {
      updateSameWidthLayout(content, height, render);
    }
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
