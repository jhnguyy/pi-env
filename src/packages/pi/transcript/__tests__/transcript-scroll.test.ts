import {
  Container,
  ProcessTerminal,
  ScrollView,
  Text,
  TuiAltScreen,
  type Component,
} from "@earendil-works/pi-tui";
import { expect, it, onTestFinished, vi } from "vitest";
import { attachActivityHost } from "../pi-host";
import { attachTranscriptScroll, type ReadingSpan } from "../transcript-scroll";

function transcript(rows: string[]) {
  const scroll = new ScrollView(new Text(), { follow: "end" });
  const repaint = () => {};
  const viewport = attachTranscriptScroll(scroll, repaint);
  return {
    scroll,
    frame(lines = rows, height = 4) {
      const document = viewport.paint(lines);
      scroll.updateLayout(document.length, height, repaint);
      return Array.from({ length: height }, (_, y) => document[scroll.scrollTop + y] ?? "");
    },
  };
}

it("stops at the natural end and still follows new output", () => {
  const initial = ["one", "two", "three", "four", "five", "six"];
  const { scroll, frame } = transcript(initial);
  const end = ["three", "four", "five", "six"];
  expect(frame()).toEqual(end);
  scroll.scrollBy(20);
  expect(frame()).toEqual(end);
  expect(frame([...initial, "seven", "eight"])).toEqual(["five", "six", "seven", "eight"]);
  expect(scroll.isFollowingEnd).toBe(true);
});

it("does not pause following if a short transcript cannot scroll up", () => {
  const { scroll, frame } = transcript(["one", "two"]);
  expect(frame()).toEqual(["one", "two", "", ""]);
  scroll.scrollBy(-1);
  expect(frame(["one", "two", "three", "four", "five"])).toEqual(["two", "three", "four", "five"]);
});

it("keeps ordinary scrollback pinned when text arrives, but lets a reader jump to the end", () => {
  const history = ["one", "two", "three", "four", "five", "six"];
  const { scroll, frame } = transcript(history);
  expect(frame()).toEqual(["three", "four", "five", "six"]);
  scroll.scrollBy(-1);
  // A fold can bring the natural end to the reader without them asking to follow again.
  expect(frame(history.slice(0, -1))).toEqual(["two", "three", "four", "five"]);
  const changed = [...history, "seven", "eight", "nine"];
  expect(frame(changed)).toEqual(["two", "three", "four", "five"]);
  scroll.scrollToEnd();
  expect(frame(changed)).toEqual(["six", "seven", "eight", "nine"]);
  expect(scroll.isFollowingEnd).toBe(true);
});

it("leaves room below an anchored line when manual collapse removes the rows under it", () => {
  const { scroll, frame } = transcript(["earlier", "visible anchor", "fold heading"]);
  expect(frame()).toEqual(["earlier", "visible anchor", "fold heading", ""]);
  scroll.scrollTo(0, { disableFollow: true });
  expect(frame(["earlier", "visible anchor", "fold heading", "detail one", "detail two"])[0]).toBe(
    "earlier",
  );
  scroll.scrollBy(1);
  expect(frame(["earlier", "visible anchor", "fold heading", "detail one", "detail two"])[0]).toBe(
    "visible anchor",
  );
  scroll.scrollTo(scroll.scrollTop, { disableFollow: true });
  const pinned = ["visible anchor", "fold heading", "", ""];
  expect(frame()).toEqual(pinned);
  scroll.scrollBy(20);
  expect(frame()).toEqual(pinned);
  scroll.scrollToEnd();
  expect(frame()).toEqual(["earlier", "visible anchor", "fold heading", ""]);
});

it("recovers the last page when the old anchor lands exactly on the last line after a fold", () => {
  const { frame } = transcript(["one", "two", "three", "four", "five", "six", "seven"]);
  expect(frame()).toEqual(["four", "five", "six", "seven"]);
  expect(frame(["fold", "start", "middle", "end"])).toEqual(["fold", "start", "middle", "end"]);
});

it("keeps surviving history from sliding down through an automatic fold and dock close", () => {
  const history = ["old 1", "old 2", "old 3", "visible 1", "visible 2"];
  const { scroll, frame } = transcript([...history, "tool 1", "tool 2", "tool 3"]);
  expect(frame(undefined, 5)).toEqual(["visible 1", "visible 2", "tool 1", "tool 2", "tool 3"]);

  const folded = [...history, "agent · 3 tools", "answer begins"];
  expect(frame(folded, 5)).toEqual([
    "visible 1",
    "visible 2",
    "agent · 3 tools",
    "answer begins",
    "",
  ]);
  expect(frame(folded, 7)).toEqual([
    "visible 1",
    "visible 2",
    "agent · 3 tools",
    "answer begins",
    "",
    "",
    "",
  ]);
  expect(scroll.isFollowingEnd).toBe(true);

  expect(frame([...folded, "more 1", "more 2", "more 3", "more 4"], 7)).toEqual([
    "visible 2",
    "agent · 3 tools",
    "answer begins",
    "more 1",
    "more 2",
    "more 3",
    "more 4",
  ]);
});

function projectedTranscript(prefix: Component[], height: number, tail?: Component) {
  const chat = new Container();
  const document = new Container();
  for (const child of [new Container(), new Container(), chat]) document.addChild(child);
  const words = Array.from({ length: 150 }, (_, i) => `word${String(i).padStart(3, "0")}`);
  for (const row of prefix) chat.addChild(row);
  chat.addChild(new Text(words.join(" "), 0, 0));
  if (tail) chat.addChild(tail);
  const scroll = new ScrollView(document, { follow: "end" });
  const repaint = () => {};
  const tui = new TuiAltScreen(new ProcessTerminal());
  tui.addChild(document);
  Object.defineProperty(tui, "getPrimaryScrollView", { value: () => scroll });
  tui.requestRender = repaint;
  const frame = (width: number) => {
    const lines = document.render(width);
    scroll.updateLayout(lines.length, height, repaint);
    return lines[scroll.scrollTop]?.match(/\bword\d+\b/)?.[0];
  };

  frame(80);
  const host = attachActivityHost(tui, (rows) => ({ rows: [...rows], prose: new Map() }), repaint);
  if (!host) throw new Error("Unable to attach the activity transcript");
  onTestFinished(host.detach);
  return { scroll, frame, remove: (row: Component) => chat.removeChild(row) };
}

const toolPreviews = () =>
  Array.from({ length: 6 }, () => ({
    render: (width: number) => ["tool ".repeat(24).slice(0, width)],
    invalidate() {},
  }));

it("keeps the first visible prose anchored when preceding tool rows truncate on resize", () => {
  const { scroll, frame } = projectedTranscript(toolPreviews(), 4);
  scroll.scrollTo(13, { disableFollow: true });
  expect(frame(80)).toBe("word070");
  expect(frame(40)).toBe("word070");
  expect(frame(48)).toBe("word066");
  expect(frame(48)).toBe("word066");
  expect(frame(80)).toBe("word070");
});

it("tracks the same prose when preceding rows fold in the resize frame", () => {
  const headers = toolPreviews();
  const { scroll, frame, remove } = projectedTranscript(headers, 4);
  scroll.scrollTo(13, { disableFollow: true });
  expect(frame(80)).toBe("word070");
  for (const row of headers.slice(1)) remove(row);
  expect(frame(40)).toBe("word070");
});

it("uses the reader's new position after scrolling away and back", () => {
  const { scroll, frame } = projectedTranscript([], 4);
  frame(40);
  scroll.scrollTo(15, { disableFollow: true });
  expect(frame(40)).toBe("word075");
  expect(frame(80)).toBe("word070");
  scroll.scrollBy(-1);
  expect(frame(80)).toBe("word060");
  scroll.scrollBy(1);
  expect(frame(80)).toBe("word070");
  expect(frame(40)).toBe("word070");
});

it.each([false, true])("anchors a resize after a fold (padding repainted: %s)", (repainted) => {
  const details = new Text("hidden detail ".repeat(30), 0, 0);
  const { scroll, frame, remove } = projectedTranscript([], 8, details);
  scroll.scrollTo(9, { disableFollow: true });
  expect(frame(80)).toBe("word090");
  remove(details);
  expect(frame(80)).toBe("word090");
  if (repainted) expect(frame(80)).toBe("word090");
  expect(frame(40)).toBe("word090");
});

it("skips prose-anchor reconciliation on unchanged view-only scroll frames", () => {
  const scroll = new ScrollView(new Text(), { follow: "end" });
  const repaint = () => {};
  const viewport = attachTranscriptScroll(scroll, repaint);
  const owner = new Text();
  const lines = ["a", "b", "prose 1", "prose 2", "prose 3", "c", "d", "e"];
  const trackedSpans: ReadingSpan[] = [{ owner, index: 1, start: 2, height: 3 }];
  const findSpy = vi.spyOn(trackedSpans, "find");

  const document = viewport.paint(lines, { width: 80, spans: trackedSpans });
  scroll.updateLayout(document.length, 4, repaint);
  scroll.scrollTo(3, { disableFollow: true });
  findSpy.mockClear();

  // View-only wheel scroll updates layout without repainting prose.
  scroll.scrollBy(-1);
  scroll.updateLayout(document.length, 4, repaint);
  expect(scroll.scrollTop).toBe(2);
  expect(findSpy).not.toHaveBeenCalled();

  // When a new prose layout is painted, anchor reconciliation runs and tracks { owner, index }.
  const shiftedLines = ["prose 1", "prose 2", "prose 3", "c", "d", "e"];
  const nextDocument = viewport.paint(shiftedLines, {
    width: 80,
    spans: [{ owner, index: 1, start: 0, height: 3 }],
  });
  scroll.updateLayout(nextDocument.length, 4, repaint);
  expect(scroll.scrollTop).toBe(0);
  expect(findSpy).toHaveBeenCalledTimes(1);
});
