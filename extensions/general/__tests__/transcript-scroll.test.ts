import { ScrollView, Text } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { attachTranscriptScroll } from "../transcript/transcript-scroll";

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

it("scrolls until the last line is at the top, then resumes normal following at End", () => {
  const { scroll, frame } = transcript(["one", "two", "three", "four", "five", ""]);
  expect(frame()).toEqual(["three", "four", "five", ""]);
  scroll.scrollBy(20);
  expect(frame()).toEqual(["five", "", "", ""]);
  expect(scroll.isFollowingEnd).toBe(false);
  scroll.scrollToEnd();
  expect(frame()).toEqual(["three", "four", "five", ""]);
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
  expect(frame()).toEqual(["visible anchor", "fold heading", "", ""]);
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
