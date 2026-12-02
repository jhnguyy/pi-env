import type { Theme } from "@earendil-works/pi-coding-agent";
import { Box, Container, type Component } from "@earendil-works/pi-tui";
import type { NativeToolRenderContext } from "../tool-rendering/tool-render";

export const PANEL_INSET = 3;

/** Leave an uncolored gutter and keep rendering and mouse coordinates in the same space. */
export function insetComponent(body: Component, columns: number): Component {
  const insetForWidth = (width: number) => (width > columns * 2 ? columns : 0);
  const gutter = " ".repeat(columns);
  let cached: { source: readonly string[]; lines: readonly string[] } | undefined;
  return {
    render(width) {
      const inset = insetForWidth(width);
      const lines = body.render(width - inset);
      if (!inset) {
        cached = undefined;
        return lines;
      }
      if (cached?.source !== lines)
        cached = { source: lines, lines: lines.map((line) => gutter + line) };
      return cached.lines;
    },
    handleMouse(event) {
      const inset = insetForWidth(event.width);
      if (event.x < inset) return;
      return body.handleMouse?.({ ...event, x: event.x - inset, width: event.width - inset });
    },
    invalidate() {
      cached = undefined;
      body.invalidate();
    },
  };
}

export function toolDetailPanel(
  theme: Theme,
  {
    isPartial,
    isError,
    outputPad,
  }: Pick<NativeToolRenderContext, "isPartial" | "isError" | "outputPad">,
  selfFramed: boolean,
): Box | Container {
  if (selfFramed) return new Container();
  const background = isPartial ? "toolPendingBg" : isError ? "toolErrorBg" : "toolSuccessBg";
  return new Box(outputPad, 1, (line) => theme.bg(background, line));
}
