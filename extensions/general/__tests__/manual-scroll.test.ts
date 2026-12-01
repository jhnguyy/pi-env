import { ScrollView, Text } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { attachManualScroll } from "../transcript/manual-scroll";

function transcript(rows: string[]) {
  const scroll = new ScrollView(new Text(), { follow: "end" });
  const repaint = () => {};
  const manual = attachManualScroll(scroll, repaint);
  return {
    scroll,
    frame(lines = rows, height = 4) {
      const document = manual.paint(lines);
      scroll.updateLayout(document.length, height, repaint);
      return document.slice(scroll.scrollTop, scroll.scrollTop + height);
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
  expect(frame()).toEqual(["earlier", "visible anchor", "fold heading"]);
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
