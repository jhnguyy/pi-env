import type { Theme } from "@earendil-works/pi-coding-agent";
import { Box, Container, type Component } from "@earendil-works/pi-tui";
import type { NativeToolRenderContext } from "../../_shared/tool-render";

export const PANEL_INSET = 3;

/** Leave an uncolored gutter and keep rendering and mouse coordinates in the same space. */
export function insetComponent(body: Component, columns: number): Component {
  const insetForWidth = (width: number) => (width > columns * 2 ? columns : 0);
  return {
    render(width) {
      const inset = insetForWidth(width);
      const gutter = " ".repeat(inset);
      return body.render(width - inset).map((line) => gutter + line);
    },
    handleMouse(event) {
      const inset = insetForWidth(event.width);
      if (event.x < inset) return;
      return body.handleMouse?.({ ...event, x: event.x - inset, width: event.width - inset });
    },
    invalidate: () => body.invalidate(),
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
