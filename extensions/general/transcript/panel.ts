import type { Theme, ThemeBg } from "@earendil-works/pi-coding-agent";
import { Box, Container, type TuiMouseEvent } from "@earendil-works/pi-tui";
import type { NativeToolRenderContext } from "../../_shared/tool-render";

export const PANEL_INSET = 5;

function insetForWidth(width: number): number {
  return width > PANEL_INSET * 2 ? PANEL_INSET : 0;
}

/** Offset the native Box, leaving an uncolored gutter. Keep mouse coordinates local to the box. */
export class TranscriptPanel extends Box {
  constructor(theme: Pick<Theme, "bg">, background: ThemeBg) {
    super(0, 0, (line) => theme.bg(background, line));
  }

  override render(width: number): string[] {
    const inset = insetForWidth(width);
    const gutter = " ".repeat(inset);
    return super.render(width - inset).map((line) => gutter + line);
  }

  override handleMouse(event: TuiMouseEvent) {
    const inset = insetForWidth(event.width);
    if (event.x < inset) return undefined;
    return super.handleMouse({ ...event, x: event.x - inset, width: event.width - inset });
  }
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
