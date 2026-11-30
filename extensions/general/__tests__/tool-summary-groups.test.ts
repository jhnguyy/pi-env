import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import type { Component } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { ToolSummaryGroups } from "../tool-summary-groups";

const call = (id: string) => fauxToolCall("read", { path: id }, { id });
const batch = (...ids: string[]) => fauxAssistantMessage(ids.map(call), { stopReason: "toolUse" });
const line = (text: string): Component => ({ render: () => [text], invalidate() {} });

function summaries(notices: () => boolean = () => false) {
  const groups = new ToolSummaryGroups(notices);
  groups.setExpansionSource(() => false);
  return groups;
}

it("starts a fresh summary run below prose and joins subsequent tool-only messages", () => {
  const groups = summaries();
  groups.observe(batch("a"));
  groups.observe(batch("b"));
  groups.observe(fauxAssistantMessage([fauxText("Prose"), call("c")], { stopReason: "toolUse" }));
  groups.observe(batch("d"));
  const rows = ["a", "b", "c", "d"].map((id) => groups.row(id, line(id)));
  expect(rows.map((row) => row.render(80))).toEqual([["a", "b"], [], ["c", "d"], []]);
});

it("keeps assistant batches separate when native notices can intervene", async () => {
  let notices = false;
  const groups = summaries(() => notices);
  groups.observe(batch("a", "b"));
  groups.observe(batch("c"));
  const rows = ["a", "b", "c"].map((id) => groups.row(id, line(id)));
  expect(rows.map((row) => row.render(80))).toEqual([["a", "b", "c"], [], []]);
  await Promise.resolve();
  notices = true;
  expect(rows.map((row) => row.render(80))).toEqual([["a", "b"], [], ["c"]]);
});

it("does not hide or substitute rows when a later batch reuses a call ID", () => {
  const groups = summaries();
  groups.observe(batch("same"));
  const first = groups.row("same", line("first"));
  groups.observe(batch("same", "other"));
  const second = groups.row("same", line("second"));
  const other = groups.row("other", line("other"));
  expect([first, second, other].map((row) => row.render(80))).toEqual([
    ["first"],
    ["second"],
    ["other"],
  ]);
});

it("keeps an image-bearing row in place and shows the native row order in detail mode", () => {
  const groups = summaries();
  groups.observe(batch("a", "b", "c", "d"));
  const rows = ["a", "b", "c", "d"].map((id) => groups.row(id, line(id)));
  groups.setImageBoundary("b", true);
  expect(rows.map((row) => row.render(80))).toEqual([["a"], ["b"], ["c", "d"], []]);
  groups.setExpansionSource(() => true);
  expect(rows.map((row) => row.render(80))).toEqual([["a"], ["b"], ["c"], ["d"]]);
});
