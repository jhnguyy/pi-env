import { stripTerminalSequences, type ScrollView } from "@earendil-works/pi-tui";

/** Give manual scrolling and forward-only follow the same space below the transcript. */
export function attachTranscriptScroll(scroll: ScrollView, requestRender: () => void) {
  const { scrollBy, scrollToEnd, updateLayout } = scroll;
  let manual = !scroll.isFollowingEnd;
  let pending = 0;
  let resume = false;
  let trailingBlanks = 0;
  let measuredSpace = 0;
  let paintedSpace = 0;
  const pin = () => scroll.scrollTo(scroll.scrollTop, { disableFollow: true });

  scroll.scrollBy = (delta) => {
    if (!manual && scroll.isFollowingEnd && delta > 0 && scroll.viewportHeight > 1) {
      // Start at the current line, not at the end of the newly extended range.
      manual = true;
      pin();
      pending = delta;
      requestRender();
      return 0;
    }
    if (pending) {
      pending += delta;
      return 0;
    }
    const remaining = scrollBy.call(scroll, delta);
    if (manual && scroll.isFollowingEnd) pin();
    else if (!scroll.isFollowingEnd) manual = true;
    return remaining;
  };

  scroll.scrollToEnd = () => {
    manual = false;
    pending = 0;
    resume = true;
    scrollToEnd.call(scroll);
    requestRender();
  };

  scroll.updateLayout = (content, height, render) => {
    manual ||= !scroll.isFollowingEnd;
    const realHeight = content - paintedSpace;
    const lastLine = Math.max(0, realHeight - trailingBlanks - 1);
    const naturalTop = Math.max(0, realHeight - height);
    // Recover the last page if the old offset would leave only the final line (or nothing).
    const forwardTop = scroll.scrollTop < lastLine ? scroll.scrollTop : naturalTop;
    const extra = manual
      ? Math.max(0, height - 1 - trailingBlanks)
      : !resume && forwardTop > naturalTop
        ? forwardTop + height - realHeight
        : 0;
    resume = false;

    if (manual && scroll.isFollowingEnd) pin();
    // Layout measures the dock after the document is painted. Correct the range before Pi
    // positions the document, then match the rendered extent for the scrollbar on repaint.
    updateLayout.call(scroll, realHeight + extra, height, render);
    if (manual && scroll.isFollowingEnd) pin();
    if (pending) {
      const delta = pending;
      pending = 0;
      scroll.scrollBy(delta);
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
      scroll.scrollBy = scrollBy;
      scroll.scrollToEnd = scrollToEnd;
      scroll.updateLayout = updateLayout;
    },
  };
}
