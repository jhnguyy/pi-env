import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import type { Component } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { leftClickAt } from "../../__tests__/rendering";
import { ToolSummaryGroups } from "../transcript/tool-summary-groups";

const call = (id: string) => fauxToolCall("read", { path: id }, { id });
const batch = (...ids: string[]) => fauxAssistantMessage(ids.map(call), { stopReason: "toolUse" });
const line = (text: string): Component => ({ render: () => [text], invalidate() {} });

function summaries(notices: () => boolean = () => false) {
  return new ToolSummaryGroups({ expanded: () => false, noticesVisible: notices });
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

it("leaves a sibling in its own slot when the leading row stops contributing a summary", () => {
  const groups = summaries();
  groups.observe(batch("a", "b"));
  const a = groups.row("a", line("a"));
  const b = groups.row("b", line("b"));
  expect([a.render(80), b.render(80)]).toEqual([["a", "b"], []]);
  groups.removeSummary("a");
  expect(b.render(80)).toEqual(["b"]);
  const collapsed = groups.row("a", line("a"));
  expect([collapsed.render(80), b.render(80)]).toEqual([["a", "b"], []]);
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

it("samples notice settings once and draws each member once in a long cross-message run", () => {
  let settingsReads = 0;
  let draws = 0;
  const groups = summaries(() => {
    settingsReads++;
    return false;
  });
  const ids = Array.from({ length: 512 }, (_, i) => `call-${i}`);
  const rows = ids.map((id) => {
    groups.observe(batch(id));
    return groups.row(id, {
      render() {
        draws++;
        return [id];
      },
      invalidate() {},
    });
  });
  expect(rows.flatMap((row) => row.render(80))).toEqual(ids);
  expect(draws).toBe(ids.length);
  expect(settingsReads).toBe(1);
});

it("does not need notice settings for siblings of a single assistant message", () => {
  const groups = summaries(() => {
    throw new Error("Unexpected settings lookup.");
  });
  groups.observe(batch("a", "b"));
  const first = groups.row("a", line("a"));
  const second = groups.row("b", line("b"));
  expect([first.render(80), second.render(80)]).toEqual([["a", "b"], []]);
});

it("rebuilds membership from the selected branch without pulling in abandoned calls", () => {
  const session = SessionManager.inMemory();
  const root = session.appendMessage(batch("a"));
  session.appendMessage(batch("old"));
  const groups = summaries();
  groups.replay(session);
  const head = groups.row("a", line("a"));
  groups.row("old", line("old"));
  expect(head.render(80)).toEqual(["a", "old"]);

  session.branch(root);
  session.appendMessage(batch("new"));
  groups.replay(session);
  const follower = groups.row("new", line("new"));
  expect(head.render(80)).toEqual(["a", "new"]);
  expect(follower.render(80)).toEqual([]);
});

it.each([true, false])("respects the display flag on a committed custom entry (%s)", (display) => {
  const session = SessionManager.inMemory();
  const groups = summaries();
  groups.replay(session);
  const first = batch("a");
  groups.observe(first);
  session.appendMessage(first);
  session.appendCustomMessageEntry("fixture", "Turn-boundary notice", display);
  groups.observeCommittedEntries(session);
  groups.observe(batch("b"));
  const a = groups.row("a", line("a"));
  const b = groups.row("b", line("b"));
  expect([a.render(80), b.render(80)]).toEqual(display ? [["a"], ["b"]] : [["a", "b"], []]);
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

it("keeps the sibling below a live tail in place until the run can regroup", () => {
  let live = true;
  const groups = new ToolSummaryGroups({
    expanded: () => false,
    noticesVisible: () => false,
    separateRow: (id) => live && id === "b",
  });
  groups.observe(batch("a", "b", "c"));
  const rows = ["a", "b", "c"].map((id) => groups.row(id, line(id)));
  expect(rows.map((row) => row.render(80))).toEqual([["a"], ["b"], ["c"]]);
  live = false;
  expect(rows.map((row) => row.render(80))).toEqual([["a", "b", "c"], [], []]);
});

it("only forwards clicks after a row was painted independently by the projection", () => {
  let projecting = false;
  const groups = new ToolSummaryGroups({
    expanded: () => false,
    noticesVisible: () => false,
    projecting: () => projecting,
  });
  groups.observe(batch("a", "b"));
  const a = groups.row("a", line("a"));
  groups.row("b", line("b"));
  const click = leftClickAt(0, 80, 1);

  expect(a.render(80)).toEqual(["a", "b"]);
  expect(a.handleMouse?.(click)).toMatchObject({ handled: true });
  projecting = true;
  expect(a.render(80)).toEqual(["a"]);
  projecting = false;
  expect(a.handleMouse?.(click)).toBeUndefined();
});

it("keeps an image-bearing row in place and shows the native row order in detail mode", () => {
  let expanded = false;
  const groups = new ToolSummaryGroups({ expanded: () => expanded, noticesVisible: () => false });
  groups.observe(batch("a", "b", "c", "d"));
  const rows = ["a", "b", "c", "d"].map((id) => groups.row(id, line(id)));
  groups.setImageBoundary("b", true);
  expect(rows.map((row) => row.render(80))).toEqual([["a"], ["b"], ["c", "d"], []]);
  expanded = true;
  expect(rows.map((row) => row.render(80))).toEqual([["a"], ["b"], ["c"], ["d"]]);
});
