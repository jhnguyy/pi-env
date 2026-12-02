import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  ScrollView,
  Text,
  truncateToWidth,
  type Component,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";

export type PanelPreview = {
  source: string | Component;
  label: string;
  text: string;
  maxRows?: number;
};
const EMPTY: readonly string[] = [];

/** The live preview frame shared by regular tool rows and the fullscreen transcript. */
export class LivePanel implements Component {
  private readonly text = new Text("", 0, 0);
  private readonly scroll = new ScrollView(this.text, { follow: "end" });
  private preview: PanelPreview | undefined;
  private outputPad = 0;

  constructor(
    private readonly theme: Pick<Theme, "fg" | "bg">,
    private readonly maxRows: () => number,
  ) {}

  set(preview: PanelPreview | undefined, outputPad: number): void {
    if (preview?.source !== this.preview?.source) this.scroll.scrollToEnd();
    this.preview = preview;
    this.outputPad = outputPad;
    this.text.setText(preview?.text ?? "");
  }

  render(width: number): readonly string[] {
    if (!this.preview || width < 1) return EMPTY;
    const limit = Math.min(this.maxRows(), this.preview.maxRows ?? Infinity);
    if (limit < 2) return EMPTY;
    const padding = Math.min(this.outputPad, Math.max(0, Math.floor((width - 2) / 2)));
    const gutter = " ".repeat(padding);
    const innerWidth = width - padding * 2;
    const lines = this.text.render(innerWidth);
    const visible = Math.min(limit - 1, lines.length);
    this.scroll.updateLayout(lines.length, visible, () => {});
    const heading = truncateToWidth(this.theme.fg("success", this.preview.label), innerWidth);
    const top = this.scroll.scrollTop;
    return [heading, ...lines.slice(top, top + visible)].map((line) =>
      this.theme.bg("toolPendingBg", truncateToWidth(gutter + line, width, "", true)),
    );
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel" || !event.wheelDelta) return;
    const remaining = this.scroll.scrollBy(event.wheelDelta);
    if (remaining !== event.wheelDelta) return { handled: true };
  }

  invalidate(): void {
    this.text.invalidate();
  }
}
