import { stripTerminalSequences, type ScrollView } from "@earendil-works/pi-tui";

/** Extend the native scroll range only while the reader controls the transcript. */
export function attachManualScroll(scroll: ScrollView, requestRender: () => void) {
  const { scrollBy, scrollToEnd, updateLayout } = scroll;
  let manual = !scroll.isFollowingEnd;
  let pending = 0;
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
    const wasManual = manual;
    manual = false;
    pending = 0;
    scrollToEnd.call(scroll);
    if (wasManual) requestRender();
  };

  scroll.updateLayout = (content, height, render) => {
    const previousHeight = scroll.viewportHeight;
    manual ||= !scroll.isFollowingEnd;
    if (manual && scroll.isFollowingEnd) pin();
    updateLayout.call(scroll, content, height, render);
    if (manual) {
      if (scroll.isFollowingEnd) pin();
      if (pending) {
        const delta = pending;
        pending = 0;
        scroll.scrollBy(delta);
      }
      if (height !== previousHeight) requestRender();
    }
  };

  return {
    paint(lines: readonly string[]): readonly string[] {
      if (!manual && scroll.isFollowingEnd) return lines;
      manual = true;
      let end = lines.length;
      while (end > 0 && !stripTerminalSequences(lines[end - 1]).trim()) end--;
      const extra = scroll.viewportHeight - 1 - (lines.length - end);
      return end && extra > 0 ? [...lines, ...Array<string>(extra).fill("")] : lines;
    },
    detach() {
      scroll.scrollBy = scrollBy;
      scroll.scrollToEnd = scrollToEnd;
      scroll.updateLayout = updateLayout;
    },
  };
}
