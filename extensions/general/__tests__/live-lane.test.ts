import { ScrollView } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { LiveLane } from "../transcript/live-lane";

it("reuses space without scrolling backwards when live work finishes and folds", () => {
  const lane = new LiveLane();
  const body = Array.from({ length: 32 }, (_, i) => `History ${i}`);
  const view = new ScrollView({ render: () => [], invalidate() {} }, { follow: "end" });
  const paint = (rows: readonly string[], output: readonly string[] = []) => {
    const lines = lane.paint(80, rows, output);
    view.updateLayout(lines.length, 24, () => {});
    return lines;
  };
  expect(paint(body)).toBe(body);
  lane.start();
  const output = Array.from({ length: 14 }, (_, i) => `Output ${i}`);
  expect(paint(body, output).slice(-10)).toEqual(output.slice(-10));
  const before = view.scrollTop;
  expect(paint(body).slice(-10)).toEqual(Array(10).fill(""));
  expect(view.scrollTop).toBe(before);
  const folded = [...body.slice(0, -3), "▸ agent", "Answer"];
  expect(paint(folded).slice(-11)).toEqual(Array(11).fill(""));
  expect(view.scrollTop).toBe(before);
  expect(paint([...folded, "Next tool"], ["Next output"])).toContain("Next output");
  expect(view.scrollTop).toBe(before);
  paint([...body, "Later tool"], ["Later output"]);
  expect(view.scrollTop).toBeGreaterThan(before);
  view.scrollTo(2);
  paint([...body, "Another tool", "Update"]);
  expect(view.scrollTop).toBe(2);
  expect(lane.paint(80, body, output, 12).slice(body.length)).toEqual(output.slice(-6));
});

it("does not retain the height of a detail opened while the viewport is pinned", () => {
  const lane = new LiveLane();
  const body = Array.from({ length: 32 }, (_, i) => `History ${i}`);
  const details = body.concat(Array<string>(100).fill("Detail"));
  const view = new ScrollView({ render: () => [], invalidate() {} }, { follow: "end" });
  const paint = (rows: readonly string[]) => {
    const lines = lane.paint(80, rows, [], 24, view.isFollowingEnd);
    view.updateLayout(lines.length, 24, () => {});
    return lines;
  };
  lane.start();
  const closed = paint(body);
  const top = view.scrollTop;
  view.scrollTo(top, { disableFollow: true });
  paint(details);
  expect(view.scrollTop).toBe(top);
  expect(paint(body)).toEqual(closed);
  expect(view.scrollTop).toBe(top);
});
