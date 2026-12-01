import "../../__tests__/tui-setup";
import {
  ToolExecutionComponent,
  type ToolRendererResolver,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Box, Text, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { componentText, leftClickAt } from "../../__tests__/rendering";
import { compactToolCallRenderer } from "../../_shared/tool-render";
import general from "../index";
import { LiveToolTail } from "../transcript/live-tool-tail";
import { compactToolRows } from "../transcript/tool-rows";
import { ToolSummaryGroups } from "../transcript/tool-summary-groups";

const defaultWidth = 74;

function tool(
  name: string,
  args: unknown,
  native?: ToolRenderers,
  outputPad = 0,
  projecting = false,
): ToolExecutionComponent {
  let resolver: ToolRendererResolver | undefined;
  general({
    getSettings: () => ({}),
    on() {
      return () => {};
    },
    registerToolRenderer(renderer: ToolRendererResolver) {
      resolver = renderer;
    },
  });
  const tui = { requestRender() {} } as TUI;
  return new ToolExecutionComponent(
    name,
    "call-1",
    args,
    { showImages: false, outputPad },
    projecting
      ? compactToolRows(
          name,
          () => native,
          new ToolSummaryGroups({
            projecting: () => true,
            expanded: () => false,
            noticesVisible: () => false,
          }),
          new LiveToolTail(),
        )
      : resolver?.(name, () => native),
    tui,
    "/fixture",
  );
}

function clickRow(row: ToolExecutionComponent) {
  const height = row.render(defaultWidth).length;
  return row.handleMouse(leftClickAt(1, defaultWidth, height));
}

const text = (row: ToolExecutionComponent, width = defaultWidth) =>
  componentText(row, width).trimEnd();

describe("compact tool transcript", () => {
  it("aligns tool, preview and end of duration across collapsed rows", () => {
    const read = tool("read", { path: "app.ts" });
    const bash = tool("bash", { command: "npm test" });
    expect(text(read).trimStart()).toMatch(/^… read\b/u);
    read.updateResult({ content: [], isError: false, durationMs: 24 });
    bash.updateResult({ content: [], isError: true, durationMs: 2100 });
    const a = text(read).trimStart();
    const b = text(bash).trimStart();
    expect(a).toMatch(/^✓ read +app\.ts +24 ms$/);
    expect(b).toMatch(/^✗ bash +npm test +2\.1 s$/);
    expect(a.indexOf("read")).toBe(b.indexOf("bash"));
    expect(a.indexOf("app.ts")).toBe(b.indexOf("npm test"));
    expect(a.length).toBe(b.length);
  });

  it("bounds wide or multiline previews without losing status and timing", () => {
    const row = tool("read", { path: `\x1b[31m${"窓".repeat(80)}\nmore\x1b[0m` });
    row.updateResult({ content: [], isError: true, durationMs: 24 });
    const line = text(row, 42).trimStart();
    expect(line).toMatch(/✗ read +窓+… +24 ms$/);
    for (const width of [4, 12, 23, 42, defaultWidth]) {
      const lines = row.render(width).filter(Boolean);
      expect(lines).toHaveLength(1);
      for (const line of lines) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
    }
  });

  it("uses native row clicks and preserves cooperating custom renderers and completion", () => {
    const seen: boolean[] = [];
    const row = tool(
      "edit",
      { path: "app.ts" },
      {
        renderCall(_args, _theme, ctx) {
          ctx.state.hasCall = true;
          return new Text("native edit call", 0, 0);
        },
        renderResult(result, { isPartial }, _theme, ctx) {
          seen.push(isPartial);
          if (isPartial && result.content.length) throw new Error("Partial renderer failed");
          return new Text(ctx.state.hasCall ? "native diff" : "missing call", 0, 0);
        },
      },
    );
    expect(clickRow(row)?.handled).not.toBe(true);
    row.updateResult({ content: [], isError: false }, true);
    expect(text(row)).not.toContain("native diff");
    expect(clickRow(row)?.handled).toBe(true);
    expect(text(row)).toContain("native edit call");
    expect(text(row)).toContain("native diff");
    expect(text(row)).not.toMatch(/[✓✗…] edit/);
    row.updateResult(
      { content: [{ type: "text", text: "Partial fallback" }], isError: false },
      true,
    );
    expect(text(row)).toContain("Partial fallback");
    expect(clickRow(row)?.handled).toBe(true);
    row.updateResult({ content: [], isError: false, durationMs: 75 });
    expect(seen).toEqual([true, true, false]);
    expect(text(row)).not.toContain("native diff");
    expect(text(row)).toContain("75 ms");
  });

  it.each(["read", "edit", "codemode"])(
    "keeps the %s disclosure anchored while the tool renders its details",
    (name) => {
      const selfFramed = name === "edit";
      const row = tool(
        name,
        name === "codemode" ? { code: "text(1)" } : {},
        {
          renderShell: selfFramed ? "self" : "default",
          renderCall(_args, _theme, ctx) {
            const header = new Text("Native heading", 0, 0);
            if (!selfFramed) return header;
            const box = new Box(ctx.outputPad, 1);
            box.addChild(header);
            return box;
          },
          renderResult() {
            return new Text("Native result", selfFramed ? 2 : 0, 0);
          },
        },
        2,
        true,
      );
      row.updateResult({ content: [{ type: "text", text: "Codemode output" }], isError: false });
      const collapsed = text(row).split("\n")[1];
      expect(collapsed).toMatch(new RegExp(`^  ▸ +✓ ${name}`));
      expect(clickRow(row)?.handled).toBe(true);
      const lines = text(row).split("\n");
      expect(lines[1].trimEnd()).toBe(collapsed.replace("▸", "▾"));
      expect(lines[2].trim()).toBe("");
      expect(lines[3].trimEnd()).toBe(name === "codemode" ? "     Script" : "     Native heading");
      if (!selfFramed) {
        expect(lines[4].trimEnd()).toBe(
          name === "codemode" ? "     text(1)" : "     Native result",
        );
      } else {
        // The self-framed renderer owns the heading box and the spacing before its result.
        expect(lines[4].trim()).toBe("");
        expect(lines[5].trimEnd()).toBe("     Native result");
      }
      expect(clickRow(row)?.handled).toBe(true);
      expect(text(row).split("\n").slice(1)).toEqual([collapsed.trimEnd()]);
    },
  );

  it("preserves the header and frames fallback text when tool renderers fail", () => {
    const broken = () => {
      throw new Error("Renderer failed");
    };
    const row = tool("custom", {}, { renderCall: broken, renderResult: broken }, 1, true);
    row.updateResult({ content: [{ type: "text", text: "Saved output" }], isError: false });
    expect(clickRow(row)?.handled).toBe(true);
    expect(text(row)).toMatch(/▾  ✓ custom[^\n]*\n[^\n]*\n {4}Saved output/);
    const [, , padding] = row.render(defaultWidth);
    expect(padding).toMatch(/^ {3}\x1b\[48[;:]/);
    expect(clickRow(row)?.handled).toBe(true);
    expect(text(row)).toContain("▸  ✓ custom");
    expect(text(row)).not.toContain("Saved output");
  });

  it("counts Codemode calls by tool and shows one aligned tree on expansion", () => {
    const row = tool("codemode", { code: 'text("from script")' });
    const read = { name: "read", args: '{"path":"app.ts"}', status: "running" };
    const bash = {
      name: "bash",
      args: '{"command":"npm test"}',
      status: "error",
      error: "exit 1: test failed because the expected record was unavailable",
      durationMs: 132,
    };
    const invalid = { name: "invalid", args: "{}", status: "unrecognized" };
    row.updateResult({ content: [], isError: false, details: { calls: [read, invalid] } }, true);
    expect(text(row)).toMatch(/… codemode +read: 1$/);
    row.updateResult({
      content: [
        { type: "text", text: "Script completed\nWall time 0.2 seconds\nOutput:\n" },
        { type: "text", text: "script output" },
      ],
      isError: false,
      durationMs: 158,
      details: {
        calls: [{ ...read, status: "cancelled" }, invalid, { ...read, status: "ok" }, bash],
      },
    });
    expect(text(row, 110)).toMatch(
      /✓ codemode +read: 2 · bash: 1 · 1 failed · 1 cancelled +158 ms$/,
    );
    expect(clickRow(row)?.handled).toBe(true);
    const expanded = text(row);
    expect(expanded).toMatch(/\n {5}├─ ⊘ read +app\.ts/);
    expect(expanded).toMatch(/\n {5}└─ ✗ bash +npm test +132 ms/);
    expect(expanded).toMatch(/└─ ✗ bash[^\n]*\n +exit 1/);
    expect(expanded).toMatch(
      /exit 1[\s\S]*\n {3}Script[^\n]*\n {3}text\("from script"\)[\s\S]*\n {3}Output[^\n]*\n {3}script output/,
    );
    expect(expanded).not.toMatch(/Wall time|^\s*codemode\s*$|invalid/m);
    expect(text(row, 42)).toMatch(/\n {10}exit 1[^\n]*\n {10}\S/);

    for (const width of [42, defaultWidth, 100]) {
      const lines = text(row, width).split("\n");
      const parent = lines.find((line) => line.includes("158 ms"))!;
      const child = lines.find((line) => line.includes("132 ms"))!;
      expect(parent.indexOf("read: 2")).toBeGreaterThan(0);
      expect(child.indexOf("npm test")).toBe(parent.indexOf("read: 2"));
      expect(visibleWidth(parent)).toBe(width);
      expect(visibleWidth(child)).toBe(width);
    }
  });

  it.each([0, 1])("keeps a Codemode child error under its row at narrow widths (pad %s)", (pad) => {
    const row = tool("codemode", {}, undefined, pad);
    row.updateResult({
      content: [],
      isError: false,
      details: { calls: [{ name: "bash", args: "{}", status: "error", error: "E" }] },
    });
    row.setExpanded(true);
    for (const width of [6, 7, 8, 12]) {
      const lines = text(row, width)
        .split("\n")
        .filter((line) => line.trim());
      const [, child, error] = lines;
      expect(error.trim()).toBe("E");
      expect(error.indexOf("E")).toBeGreaterThanOrEqual(child.search(/\S/u));
      expect(lines.every((line) => visibleWidth(line) <= width)).toBe(true);
    }
  });

  it("uses a registered tool's summary without calling its expanded renderer", () => {
    const renderCall = compactToolCallRenderer("custom", (args: unknown) =>
      (args as { checks: string[] }).checks.join(" + "),
    );
    const row = tool("custom", { checks: ["types", "dependencies"] }, { renderCall });
    expect(text(row)).toContain("types + dependencies");
    row.updateArgs({ checks: null });
    expect(text(row)).toMatch(/… custom +checks$/);
  });

  it("keeps model identities and costs aligned with the padded tree", () => {
    const row = tool("codemode", {}, undefined, 3);
    row.updateResult({
      content: [],
      isError: false,
      durationMs: 20,
      details: {
        calls: [
          {
            name: "models.classify",
            args: "provider/decision",
            status: "ok",
            durationMs: 8,
            cost: 0.01,
          },
          {
            name: "models.generateImages",
            args: "provider/image",
            status: "ok",
            durationMs: 15,
            cost: 0.02,
          },
        ],
      },
    });
    row.setExpanded(true);
    const lines = text(row).split("\n");
    const parent = lines.find((line) => line.includes("20 ms"))!;
    const child = lines.find((line) => line.includes("8 ms"))!;
    expect(parent).toMatch(/^ {6}✓ codemode/);
    expect(child).toMatch(/^ {8}├─/);
    expect(child.indexOf("provider/decision")).toBe(parent.indexOf("models.classify: 1"));
    expect(visibleWidth(parent)).toBe(defaultWidth - 3);
    expect(visibleWidth(child.trimEnd())).toBe(defaultWidth - 3);
    expect(lines.join("\n")).toMatch(/provider\/decision.*\n.*\$0\.01/);
    expect(lines.join("\n")).toMatch(/provider\/image.*\n.*\$0\.02/);
    expect(lines.join("\n")).toContain("Model calls: $0.03");
  });

  it("shows an image placeholder and sanitizes control-bearing fallback output", () => {
    const row = tool("custom", {});
    row.setExpanded(true);
    row.updateResult({
      content: [{ type: "image", mimeType: "image/png\u001b[2J\u0000", data: "aW1hZ2U=" }],
      isError: false,
    });
    expect(text(row)).toMatch(/image\/png/);
    expect(row.render(defaultWidth).join("\n")).not.toMatch(/[\u0000]|\u001b\[2J/u);
    row.updateResult({
      content: [{ type: "text", text: "before\u001b[2J\u0000after" }],
      isError: false,
    });
    expect(text(row)).toContain("before after");
    expect(row.render(defaultWidth).join("\n")).not.toMatch(/[\u0000]|\u001b\[2J/u);
  });

  it("shows a historical or unknown tool without dumping opaque arguments", () => {
    const row = tool("mcp__new__tool", { token: "not-a-real-credential", payload: "private body" });
    // Reconstruction supplies the result without an execution-start notification.
    row.updateResult({ content: [{ type: "text", text: "tool failed" }], isError: true });
    expect(text(row)).toMatch(/✗ mcp__new__tool +token, payload$/);
    expect(text(row)).not.toContain("not-a-real-credential");
    expect(text(row)).not.toContain("private body");
    expect(clickRow(row)?.handled).toBe(true);
    expect(text(row)).toContain("tool failed");
  });
});
