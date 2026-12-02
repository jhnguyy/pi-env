import { stripTerminalSequences, type ScrollView } from "@earendil-works/pi-tui";

/** Hold the current top after a fold without letting the reader scroll farther past the end. */
export function attachTranscriptScroll(scroll: ScrollView, requestRender: () => void) {
  const { scrollToEnd, updateLayout } = scroll;
  let resume = false;
  let trailingBlanks = 0;
  let measuredSpace = 0;
  let paintedSpace = 0;

  scroll.scrollToEnd = () => {
    resume = true;
    scrollToEnd.call(scroll);
    requestRender();
  };

  scroll.updateLayout = (content, height, render) => {
    const realHeight = content - paintedSpace;
    const lastLine = realHeight - trailingBlanks - 1;
    const naturalTop = Math.max(0, realHeight - height);
    const top = scroll.scrollTop;
    const following = scroll.isFollowingEnd;
    // If a large fold removed the anchor, recover the last page, not just its final line.
    const keepTop = !resume && (top < lastLine || (top === lastLine && !following));
    const extra = keepTop && top > naturalTop ? top + height - realHeight : 0;
    resume = false;

    // Correct the range before Pi positions the document, then match the rendered extent
    // for the scrollbar on repaint. The extra range never goes beyond the old top.
    updateLayout.call(scroll, realHeight + extra, height, render);
    if (!following && scroll.isFollowingEnd) {
      scroll.scrollTo(scroll.scrollTop, { disableFollow: true });
    }
    measuredSpace = extra;
    if (paintedSpace !== extra) requestRender();
  };

  return {
    paint(lines: readonly string[]): readonly string[] {
      trailingBlanks = 0;
      while (
        trailingBlanks < lines.length &&
        !stripTerminalSequences(lines[lines.length - 1 - trailingBlanks]).trim()
      )
        trailingBlanks++;
      paintedSpace = measuredSpace;
      return paintedSpace ? [...lines, ...Array<string>(paintedSpace).fill("")] : lines;
    },
    detach() {
      scroll.scrollToEnd = scrollToEnd;
      scroll.updateLayout = updateLayout;
    },
  };
}
