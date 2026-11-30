import { expect, it } from "vitest";
import { projectActivity, type ActivityKind } from "../activity-groups";

function transcript(...rows: [ActivityKind, string][]): string[] {
  return projectActivity<[ActivityKind, string]>(
    rows,
    ([kind]) => kind,
    (work) => [["work", `Work: ${work.map(([, label]) => label).join(", ")}`]],
    (row) => row,
  ).map(([, label]) => label);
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

it("does not fold work without an answer, even if a later turn succeeds", () => {
  expect(
    transcript(
      ["user", "first request"],
      ["work", "first update"],
      ["interrupted", "interruption"],
      ["user", "second request"],
      ["work", "second update"],
      ["answer", "answer"],
      ["user", "third request"],
      ["work", "live update"],
    ),
  ).toEqual([
    "first request",
    "first update",
    "interruption",
    "second request",
    "Work: second update",
    "answer",
    "third request",
    "live update",
  ]);
});
