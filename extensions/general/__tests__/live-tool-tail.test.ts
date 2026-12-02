import { stripTerminalSequences, visibleWidth } from "@earendil-works/pi-tui";
import { expect, it } from "vitest";
import { LivePanel } from "../transcript/live-panel";
import { LiveToolTail } from "../transcript/live-tool-tail";

const head = { render: () => ["summary"], invalidate() {} };
const plain = (_color: string, text: string) => text;
const theme = { fg: plain, bg: plain };
const active = { isPartial: true, executionStarted: true, outputPad: 0, invalidate() {} };
const output = (toolCallId: string, text: string) => ({
  toolCallId,
  toolName: "unexpected-tool",
  partialResult: { content: [{ type: "text", text }] },
});

it("tints only the live panel, with a green label and at most ten wrapped, sanitized lines", () => {
  const live = new LiveToolTail();
  live.setView(() => false);
  live.start({ toolCallId: "call" });
  const colors: string[] = [];
  const pendingTint = "\x1b[48;5;236m";
  const row = live.row({ ...active, toolCallId: "call" }, head, {
    fg(color, text) {
      colors.push(color);
      return text;
    },
    bg(color, text) {
      return color === "toolPendingBg" ? `${pendingTint}${text}\x1b[49m` : text;
    },
  });
  live.update({ ...output("call", ""), partialResult: { details: { progress: 50 } } });
  expect(row.render(20)).toEqual(["summary"]);
  live.update(output("call", `earlier\n${"A".repeat(176)}\x1b[2J\u0000last`));
  const lines = row.render(20);
  expect(lines).toHaveLength(12);
  expect(stripTerminalSequences(lines[1]).trim()).toBe("Running");
  expect(colors).toEqual(["success"]);
  expect(lines[0]).toBe("summary");
  expect(lines.slice(1).every((line) => line.includes(pendingTint))).toBe(true);
  expect(lines.join("\n")).not.toMatch(/earlier|\u0000|\u001b\[2J/u);
  expect(lines.join("\n")).toContain("last");
  expect(lines.every((line) => visibleWidth(line) <= 20)).toBe(true);
  live.update(output("call", "界".repeat(20)));
  for (const width of [1, 11, 20]) {
    expect(
      row
        .render(width)
        .slice(1)
        .every((line) => visibleWidth(line) <= width),
    ).toBe(true);
  }
  live.end("call");
  expect(row.render(20)).toEqual(["summary"]);
});

it("collects successive text blocks in order, omitting empty blocks", () => {
  const live = new LiveToolTail();
  live.setView(() => false);
  live.start({ toolCallId: "call" });
  live.update({
    toolCallId: "call",
    toolName: "fixture",
    partialResult: { content: ["first", "", "last"].map((text) => ({ type: "text", text })) },
  });
  expect(live.previewFor("call")?.text).toBe("first\nlast");
});

it("pins the inline tail while collecting output for later calls", async () => {
  const live = new LiveToolTail();
  let details = false;
  live.setView(() => details);
  for (const id of ["root", "other"]) live.start({ toolCallId: id });
  live.start({ toolCallId: "child", parentToolCallId: "root" });
  live.start({ toolCallId: "leaf", parentToolCallId: "child" });
  live.start({ toolCallId: "sibling", parentToolCallId: "child" });
  let redraws = 0;
  const row = live.row(
    {
      ...active,
      toolCallId: "root",
      invalidate() {
        redraws++;
      },
    },
    head,
    theme,
  );
  live.update(output("leaf", "first snapshot"));
  await Promise.resolve();
  live.update(output("other", "should not steal focus"));
  expect(live.previewFor("other")?.text).toBe("should not steal focus");
  live.update(output("leaf", "latest snapshot"));
  live.update(output("sibling", "sibling output"));
  expect(live.previewFor("root")?.text).toBe("sibling output");
  expect(live.ownsRow("root")).toBe(true);
  expect(row.render(50).join("\n")).toContain("Running · unexpected-tool");
  expect(row.render(50).join("\n")).toContain("latest snapshot");
  expect(row.render(50).join("\n")).not.toContain("sibling output");
  live.end("sibling");
  expect(live.previewFor("root")?.text).toBe("latest snapshot");
  await new Promise<void>((resolve) => setImmediate(resolve));
  expect(redraws).toBe(1);
  details = true;
  expect(row.render(50)).toEqual(["summary"]);
  details = false;
  live.end("leaf");
  live.update(output("other", "next output"));
  expect(live.ownsRow("other")).toBe(true);
  expect(row.render(50)).toEqual(["summary"]);
  live.clear();
});

it("coalesces Codemode status over nested text and updates it within a ten-row panel", () => {
  const live = new LiveToolTail();
  live.setView(() => false);
  live.start({ toolCallId: "script" });
  live.start({ toolCallId: "nested", parentToolCallId: "script" });
  live.update(output("nested", "nested stdout"));
  const calls = Array.from({ length: 12 }, (_, i) => ({
    name: `child-${i + 1}`,
    args: "",
    status: "running",
  }));
  const snapshot = (children: typeof calls) =>
    live.update({
      toolCallId: "script",
      toolName: "codemode",
      partialResult: { content: [], details: { calls: children } },
    });
  const panel = new LivePanel(theme, () => 15);
  const render = () => {
    panel.set(live.previewFor("script"), 0);
    return panel.render(60).map((line) => line.trim());
  };
  snapshot([]);
  expect(render()).toEqual(["Running · unexpected-tool", "nested stdout"]);
  snapshot(calls);
  const expected = ["Running · Codemode", ...calls.slice(-9).map(({ name }) => `… ${name}`)];
  expect(render()).toEqual(expected);
  calls[11].status = "ok";
  snapshot(calls);
  expect(render()).toEqual([...expected.slice(0, -1), "✓ child-12"]);
  live.end("script");
  expect(render()).toEqual([]);
});

it("does not attach a later call's tail to a settled row rebuilt with the same ID", () => {
  const live = new LiveToolTail();
  live.setView(() => false);
  live.start({ toolCallId: "same" });
  live.update(output("same", "new process"));
  const settled = live.row({ ...active, toolCallId: "same", isPartial: false }, head, theme);
  const current = live.row({ ...active, toolCallId: "same" }, head, theme);
  expect(settled.render(60)).toEqual(["summary"]);
  expect(current.render(60).join("\n")).toContain("new process");
});

it("ignores late nested updates after their native parent has finished", () => {
  const live = new LiveToolTail();
  live.setView(() => false);
  live.start({ toolCallId: "root" });
  live.start({ toolCallId: "nested", parentToolCallId: "root" });
  live.end("root");
  live.update(output("nested", "orphaned"));
  expect(live.ownsRow("root")).toBe(false);
  live.start({ toolCallId: "next" });
  live.update(output("next", "fresh output"));
  expect(live.ownsRow("next")).toBe(true);
});
