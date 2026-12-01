import { ScrollView } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { LiveLane } from "../transcript/live-lane";

function fixture() {
  const lane = new LiveLane();
  const view = new ScrollView({ render: () => [], invalidate() {} }, { follow: "end" });
  const paint = (rows: readonly string[], output: readonly string[] = []) => {
    const lines = lane.paint(80, rows, output, 30, view.isFollowingEnd);
    view.updateLayout(lines.length, 24, () => {});
    return lines;
  };
  return { lane, view, paint };
}

it("keeps the latest output visible even when a large automatic fold holds extra blank rows", () => {
  const { lane, view, paint } = fixture();
  const body = Array.from({ length: 80 }, (_, i) => `History ${i}`);
  expect(paint(body)).toBe(body);
  lane.start();
  const output = Array.from({ length: 20 }, (_, i) => `Output ${i}`);
  expect(paint(body, output).slice(-15)).toEqual(output.slice(-15));
  const before = view.scrollTop;
  const folded = [...body.slice(0, 4), "▸ agent", "Next tool"];
  const frame = paint(folded, ["Next output"]);
  expect(view.scrollTop).toBe(before);
  expect(frame.slice(view.scrollTop)).toContain("Next output");
  expect(lane.paint(80, body, output, 12).slice(body.length)).toEqual(output.slice(-6));
  lane.reset();
  expect(paint(folded)).toBe(folded);
});

it("keeps short output visible when the input dock leaves a short viewport", () => {
  const { lane, view, paint } = fixture();
  const body = Array.from({ length: 30 }, (_, i) => `History ${i}`);
  lane.start();
  const lines = paint(body, ["Running", "Latest output"]);
  view.updateLayout(lines.length, 8, () => {});
  expect(lines.slice(view.scrollTop)).toContain("Latest output");
});

it("fills the held rows with prose before increasing the document height", () => {
  const lane = new LiveLane();
  const body = ["A settled tool row"];
  lane.start();
  const work = lane.paint(80, body, ["Tool output"]);
  lane.fillWithProse();
  expect(lane.paint(80, body, [])).toEqual([...body, ...Array(15).fill("")]);
  const writing = lane.paint(80, [...body, "First prose line"], []);
  expect(writing).toEqual([...body, "First prose line", ...Array(14).fill("")]);
  expect(writing).toHaveLength(work.length);
  const long = [...body, ...Array<string>(16).fill("Prose")];
  expect(lane.paint(80, long, [])).toEqual(long);
});

it("reflows held prose into a shorter viewport only while following", () => {
  const { lane, view } = fixture();
  lane.start();
  const work = lane.paint(80, Array<string>(80).fill("Work"), ["Running"]);
  view.updateLayout(work.length, 24, () => {});
  lane.fillWithProse();
  const paintAnswer = (following: boolean, height: number) => {
    const pad = lane.prosePadding(80, 30, 1, { following, height });
    const lines = lane.paint(80, ["Fold", ...Array<string>(pad).fill(""), "Answer"], []);
    view.updateLayout(lines.length, height, () => {});
    return lines;
  };
  const wide = paintAnswer(true, 24);
  expect(wide.slice(view.scrollTop)).toContain("Answer");
  expect(paintAnswer(false, 8)).toEqual(wide);
  const short = paintAnswer(true, 8);
  expect(short).toHaveLength(wide.length);
  expect(short.slice(view.scrollTop)).toContain("Answer");
});

it("does not retain the height of a detail opened while the viewport is pinned", () => {
  const { lane, view, paint } = fixture();
  const body = Array.from({ length: 32 }, (_, i) => `History ${i}`);
  const details = body.concat(Array<string>(100).fill("Detail"));
  lane.start();
  const closed = paint(body);
  const top = view.scrollTop;
  view.scrollTo(top, { disableFollow: true });
  paint(details);
  expect(view.scrollTop).toBe(top);
  expect(paint(body)).toEqual(closed);
  expect(view.scrollTop).toBe(top);
});
