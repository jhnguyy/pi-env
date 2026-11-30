import { expect, it } from "vitest";
import { planActivity, type ActivityRow, type WorkCounts } from "../transcript/activity-plan";

const work = (row: string, counts: WorkCounts): ActivityRow<string> => ({
  kind: "work",
  row,
  counts,
});

it("plans contiguous folds without moving work across a visible notice", () => {
  expect(
    planActivity([
      { kind: "user", row: "request" },
      work("thought and update", { thoughts: 1, updates: 1 }),
      work("failed bash", { tools: 1, failed: 1 }),
      work("retry", { tools: 1 }),
      { kind: "boundary", row: "cache notice" },
      work("codemode", { tools: 1 }),
      work("final-message thought", { thoughts: 1 }),
      { kind: "answer", row: "answer" },
    ]),
  ).toEqual([
    { kind: "row", row: "request" },
    {
      kind: "fold",
      summary: "2 tools · 1 failed · 1 update · 1 thought",
      rows: ["thought and update", "failed bash", "retry"],
    },
    { kind: "row", row: "cache notice" },
    { kind: "fold", summary: "1 tool · 1 thought", rows: ["codemode", "final-message thought"] },
    { kind: "row", row: "answer" },
  ]);
});

it.each(["user", "interrupted"] as const)("keeps unanswered work across a %s boundary", (kind) => {
  expect(
    planActivity([
      work("first update", { updates: 1 }),
      { kind, row: "turn boundary" },
      work("second update", { updates: 1 }),
      { kind: "answer", row: "answer" },
      { kind: "user", row: "third request" },
      work("live update", { updates: 1 }),
    ]),
  ).toEqual([
    { kind: "row", row: "first update" },
    { kind: "row", row: "turn boundary" },
    { kind: "fold", summary: "1 update", rows: ["second update"] },
    { kind: "row", row: "answer" },
    { kind: "row", row: "third request" },
    { kind: "row", row: "live update" },
  ]);
});
