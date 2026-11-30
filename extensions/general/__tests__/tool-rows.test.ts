import "../../__tests__/tui-setup";
import {
  ToolExecutionComponent,
  type ToolRendererResolver,
  type ToolRenderers,
} from "@earendil-works/pi-coding-agent";
import { Text, visibleWidth, type TUI } from "@earendil-works/pi-tui";
import { describe, expect, it } from "vitest";
import { componentText } from "../../__tests__/rendering";
import { compactToolCallRenderer } from "../../_shared/tool-render";
import general from "../index";

const defaultWidth = 74;

function tool(
  name: string,
  args: unknown,
  native?: ToolRenderers,
  outputPad = 0,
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
    resolver?.(name, () => native),
    tui,
    "/fixture",
  );
}

function clickRow(row: ToolExecutionComponent) {
  const height = row.render(defaultWidth).length;
  return row.handleMouse({
    type: "click",
    button: "left",
    x: 6,
    y: 1,
    screenX: 6,
    screenY: 1,
    width: defaultWidth,
    height,
    shift: false,
    alt: false,
    ctrl: false,
  });
}

const text = (row: ToolExecutionComponent, width = defaultWidth) =>
  componentText(row, width).trimEnd();

describe("compact tool transcript", () => {
  it("aligns tool, preview and end of duration across collapsed rows", () => {
    const read = tool("read", { path: "app.ts" });
    const bash = tool("bash", { command: "npm test" });
    expect(text(read)).toMatch(/└─ … read/);
    read.updateResult({ content: [], isError: false, durationMs: 24 });
    bash.updateResult({ content: [], isError: true, durationMs: 2100 });
    const a = text(read).trimStart();
    const b = text(bash).trimStart();
    expect(a).toMatch(/^└─ ✓ read +app\.ts +24 ms$/);
    expect(b).toMatch(/^└─ ✗ bash +npm test +2\.1 s$/);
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
        renderResult(_result, { isPartial }, _theme, ctx) {
          seen.push(isPartial);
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
    expect(text(row)).not.toMatch(/└─ [✓✗…] edit/);
    expect(clickRow(row)?.handled).toBe(true);
    row.updateResult({ content: [], isError: false, durationMs: 75 });
    expect(seen).toContain(false);
    expect(text(row)).not.toContain("native diff");
    expect(text(row)).toContain("75 ms");
  });

  it("updates a collapsed Codemode count and shows one aligned tree on expansion", () => {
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
    expect(text(row)).toMatch(/… codemode +1 call$/);
    row.updateResult({
      content: [
        { type: "text", text: "Script completed\nWall time 0.2 seconds\nOutput:\n" },
        { type: "text", text: "script output" },
      ],
      isError: false,
      durationMs: 158,
      details: { calls: [{ ...read, status: "cancelled" }, invalid, bash] },
    });
    expect(text(row)).toMatch(/✓ codemode +2 calls · 1 failed · 1 cancelled +158 ms$/);
    expect(clickRow(row)?.handled).toBe(true);
    const expanded = text(row);
    expect(expanded).toMatch(/\n {5}├─ ⊘ read +app\.ts/);
    expect(expanded).toMatch(/\n {5}└─ ✗ bash +npm test +132 ms/);
    expect(expanded).toMatch(/└─ ✗ bash[^\n]*\n +exit 1/);
    expect(expanded).toMatch(
      /exit 1[\s\S]*\n +Script[^\n]*\n +text\("from script"\)[\s\S]*\n +Output[^\n]*\n +script output/,
    );
    expect(expanded).not.toMatch(/Wall time|^\s*codemode\s*$|invalid/m);
    expect(text(row, 42)).toMatch(/\n {10}exit 1[^\n]*\n {10}\S/);

    for (const width of [42, defaultWidth, 100]) {
      const lines = text(row, width).split("\n");
      const parent = lines.find((line) => line.includes("158 ms"))!;
      const child = lines.find((line) => line.includes("132 ms"))!;
      expect(parent.indexOf("2 calls")).toBeGreaterThan(0);
      expect(child.indexOf("npm test")).toBe(parent.indexOf("2 calls"));
      expect(visibleWidth(parent)).toBe(width);
      expect(visibleWidth(child)).toBe(width);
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
    expect(parent).toMatch(/^ {5}└─/);
    expect(child).toMatch(/^ {8}├─/);
    expect(child.indexOf("provider/decision")).toBe(parent.indexOf("2 calls"));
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
