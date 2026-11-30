import { expect, it } from "vitest";
import { projectActivity, type ActivityKind } from "../activity-groups";

function transcript(...rows: [ActivityKind, string][]): string[] {
  return projectActivity(
    rows,
    ([kind]) => kind,
    (work) => [`Work: ${work.map(([, label]) => label).join(", ")}`],
    ([, label]) => label,
  );
}

it("folds uninterrupted work but leaves a visible notice between the two runs", () => {
  expect(
    transcript(
      ["user", "request"],
      ["work", "thinking"],
      ["work", "update"],
      ["work", "bash"],
      ["boundary", "cache notice"],
      ["work", "codemode"],
      ["answer", "answer"],
    ),
  ).toEqual([
    "request",
    "Work: thinking, update, bash",
    "cache notice",
    "Work: codemode",
    "answer",
  ]);
});

it.each(["user", "interrupted"] as const)(
  "keeps unanswered work across a %s boundary",
  (boundary) => {
    expect(
      transcript(
        ["user", "first request"],
        ["work", "first update"],
        [boundary, "turn boundary"],
        ["work", "second update"],
        ["answer", "answer"],
        ["user", "third request"],
        ["work", "live update"],
      ),
    ).toEqual([
      "first request",
      "first update",
      "turn boundary",
      "Work: second update",
      "answer",
      "third request",
      "live update",
    ]);
  },
);
