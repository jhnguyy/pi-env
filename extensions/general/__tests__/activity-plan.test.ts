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
      work("first thought", { thoughts: 1 }),
      work("failed bash", { tools: 1, failed: 1 }),
      work("retry", { tools: 1 }),
      { kind: "boundary", row: "cache notice" },
      work("codemode", { tools: 1 }),
      work("final-message thought", { thoughts: 1 }),
      { kind: "answer", row: "answer" },
      { kind: "user", row: "next request" },
    ]),
  ).toEqual([
    { kind: "user", row: "request" },
    {
      kind: "fold",
      summary: "2 tools · 1 failed · 1 thought",
      rows: ["first thought", "failed bash", "retry"],
    },
    { kind: "boundary", row: "cache notice" },
    { kind: "fold", summary: "1 tool · 1 thought", rows: ["codemode", "final-message thought"] },
    { kind: "answer", row: "answer" },
    { kind: "user", row: "next request" },
  ]);
});

it.each(["user", "interrupted"] as const)("keeps unanswered work across a %s boundary", (kind) => {
  expect(
    planActivity([
      work("first tool", { tools: 1 }),
      { kind, row: "turn boundary" },
      work("second tool", { tools: 1 }),
      { kind: "answer", row: "answer" },
      { kind: "user", row: "third request" },
      work("live thought", { thoughts: 1 }),
    ]),
  ).toEqual([
    work("first tool", { tools: 1 }),
    { kind, row: "turn boundary" },
    { kind: "fold", summary: "1 tool", rows: ["second tool"] },
    { kind: "answer", row: "answer" },
    { kind: "user", row: "third request" },
    work("live thought", { thoughts: 1 }),
  ]);
});
