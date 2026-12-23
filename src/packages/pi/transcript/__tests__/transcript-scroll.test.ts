import { Container, ScrollView, Text } from "@earendil-works/pi-tui";
import { expect, it, vi } from "vitest";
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

it("lets Pi keep the top text in view when the transcript rewraps", () => {
  const chat = new Container();
  const document = new Container();
  document.addChild(chat);
  const words = Array.from({ length: 30 }, (_, i) => `word${String(i).padStart(2, "0")}`);
  chat.addChild(new Text(words.join(" "), 0, 0));
  const scroll = new ScrollView(document, { follow: "end" });
  const repaint = () => {};
  const viewport = attachTranscriptScroll(scroll, repaint);
  const render = chat.render.bind(chat);
  chat.render = (width) => viewport.paint(render(width), { width, spans: [] });
  const topLine = (width: number) => {
    const lines = document.render(width);
    scroll.updateLayout(lines.length, 3, repaint);
    return lines[scroll.scrollTop]?.trim();
  };

  topLine(21);
  scroll.scrollTo(4, { disableFollow: true });
  expect(topLine(21)).toBe("word12 word13 word14");
  expect(topLine(14)).toBe("word12 word13");
  expect(topLine(21)).toBe("word12 word13 word14");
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
