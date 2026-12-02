import { stripTerminalSequences, type ScrollView } from "@earendil-works/pi-tui";

/** Give manual scrolling and forward-only follow the same space below the transcript. */
export function attachTranscriptScroll(scroll: ScrollView, requestRender: () => void) {
  const { scrollBy, scrollToEnd, updateLayout } = scroll;
  let mode: "follow" | "read" | "room" = scroll.isFollowingEnd ? "follow" : "read";
  let naturalTop = 0;
  let lastLine: number | undefined;
  let requestedTop: number | undefined;
  let resume = false;
  let trailingBlanks = 0;
  let measuredSpace = 0;
  let paintedSpace = 0;
  const pin = () => scroll.scrollTo(scroll.scrollTop, { disableFollow: true });

  scroll.scrollBy = (delta) => {
    if (requestedTop !== undefined) {
      requestedTop += delta;
      return 0;
    }
    if (mode === "follow" && scroll.isFollowingEnd && delta > 0 && scroll.viewportHeight > 1) {
      // Start at the current line, not at the end of the newly extended range.
      mode = "room";
      pin();
      requestedTop = scroll.scrollTop + delta;
      requestRender();
      return 0;
    }
    const remaining = scrollBy.call(scroll, delta);
    if (delta > 0 && scroll.scrollTop > naturalTop) mode = "room";
    else if (scroll.scrollTop <= naturalTop && !scroll.isFollowingEnd) mode = "read";
    if (mode !== "follow" && scroll.isFollowingEnd) pin();
    return remaining;
  };

  scroll.scrollToEnd = () => {
    mode = "follow";
    requestedTop = undefined;
    resume = true;
    scrollToEnd.call(scroll);
    requestRender();
  };

  const catchesUp = (top: number, nextNaturalTop: number): boolean => {
    if (mode !== "room") {
      if (!scroll.isFollowingEnd) mode = "read";
      return false;
    }
    // A direct jump into history means read there, even if the caller bypassed scrollBy.
    if (top <= naturalTop && (requestedTop === undefined || top < naturalTop)) {
      mode = "read";
      return false;
    }
    if (nextNaturalTop < top && top > naturalTop) return false;
    mode = "follow";
    return true;
  };

  scroll.updateLayout = (content, height, render) => {
    const realHeight = content - paintedSpace;
    const nextLastLine = Math.max(0, realHeight - trailingBlanks - 1);
    const nextNaturalTop = Math.max(0, realHeight - height);
    // Interpret a queued gesture against the screen it came from, even if this frame adds output.
    const top =
      requestedTop === undefined
        ? scroll.scrollTop
        : Math.min(Math.max(0, Math.trunc(requestedTop)), lastLine ?? nextLastLine);
    const filledRoom = catchesUp(top, nextNaturalTop);
    naturalTop = nextNaturalTop;
    lastLine = nextLastLine;
    // Recover the last page if the old offset would leave only the final line (or nothing).
    const forwardTop = top < lastLine ? top : naturalTop;
    const extra =
      mode !== "follow"
        ? Math.max(0, height - 1 - trailingBlanks)
        : !resume && forwardTop > naturalTop
          ? forwardTop + height - realHeight
          : 0;
    resume = false;

    if (mode !== "follow" && scroll.isFollowingEnd) pin();
    // Layout measures the dock after the document is painted. Correct the range before Pi
    // positions the document, then match the rendered extent for the scrollbar on repaint.
    updateLayout.call(scroll, realHeight + extra, height, render);
    if (filledRoom) scrollToEnd.call(scroll);
    else if (requestedTop !== undefined) scroll.scrollTo(top, { disableFollow: true });
    else if (mode !== "follow" && scroll.isFollowingEnd) pin();
    requestedTop = undefined;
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
