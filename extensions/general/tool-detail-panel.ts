import type { Theme } from "@earendil-works/pi-coding-agent";
import { Box, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { NativeToolRenderContext } from "../_shared/tool-render";

export const DETAIL_INSET = 5;

function toolDetailInset(width: number): number {
  return width > DETAIL_INSET * 2 ? DETAIL_INSET : 0;
}

/** Offset the native Box, leaving an uncolored gutter. Keep mouse coordinates local to the box. */
export class ToolDetailPanel extends Box {
  constructor(theme: Theme, context: Pick<NativeToolRenderContext, "isPartial" | "isError">) {
    const background = context.isPartial
      ? "toolPendingBg"
      : context.isError
        ? "toolErrorBg"
        : "toolSuccessBg";
    super(0, 0, (line) => theme.bg(background, line));
  }

  override render(width: number): string[] {
    const inset = toolDetailInset(width);
    const gutter = " ".repeat(inset);
    return super.render(width - inset).map((line) => gutter + line);
  }

  override handleMouse(event: TuiMouseEvent) {
    const inset = toolDetailInset(event.width);
    if (event.x < inset) return undefined;
    return super.handleMouse({ ...event, x: event.x - inset, width: event.width - inset });
  }
}
