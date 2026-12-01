import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  ScrollView,
  Text,
  truncateToWidth,
  type Component,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { LivePreview } from "./live-tool-tail";

export type PanelPreview = LivePreview & { source: string | Component };
const MAX_ROWS = 15;

/** A single bounded output viewport, mounted under the activity row that owns it. */
export class LivePanel implements Component {
  private readonly text = new Text("", 1, 0);
  private readonly scroll = new ScrollView(this.text, { follow: "end" });
  private preview: PanelPreview | undefined;
  private outputPad = 1;

  constructor(
    private readonly terminalRows: () => number,
    private readonly theme: Pick<Theme, "fg" | "bg">,
  ) {}

  set(preview: PanelPreview | undefined, outputPad: number): void {
    if (preview?.source !== this.preview?.source) this.scroll.scrollToEnd();
    this.preview = preview;
    if (this.outputPad !== outputPad) {
      this.outputPad = outputPad;
      this.text.setPaddingX(outputPad);
    }
    this.text.setText(preview?.text ?? "");
  }

  render(width: number): readonly string[] {
    const limit = Math.min(MAX_ROWS, Math.floor(this.terminalRows() / 2));
    if (!this.preview || width < 2 || limit < 2) return [];
    const lines = this.text.render(width);
    const visible = Math.min(limit - 1, lines.length);
    this.scroll.updateLayout(lines.length, visible, () => {});
    const heading = " ".repeat(this.outputPad) + this.theme.fg("success", this.preview.label);
    const top = this.scroll.scrollTop;
    return [heading, ...lines.slice(top, top + visible)].map((line) =>
      this.theme.bg("toolPendingBg", truncateToWidth(line, width, "", true)),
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
