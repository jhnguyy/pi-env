import type { Theme } from "@earendil-works/pi-coding-agent";
import {
  ScrollView,
  Text,
  truncateToWidth,
  type Component,
  type TUI,
  type TuiMouseEvent,
} from "@earendil-works/pi-tui";
import type { LivePreview } from "./live-tool-tail";

export type DockPreview = LivePreview & { source: string | Component };
const MAX_ROWS = 15;
const EMPTY: readonly string[] = [];

/** A bounded viewport in the input dock. Its height never becomes part of the transcript. */
export class LiveDock implements Component {
  private readonly text = new Text("", 1, 0);
  private readonly scroll = new ScrollView(this.text, { follow: "end" });
  private active = false;
  private height = 0;
  private preview: DockPreview | undefined;
  private outputPad = 1;

  constructor(
    private readonly tui: Pick<TUI, "terminal" | "requestRender">,
    private readonly theme: Pick<Theme, "fg" | "bg">,
    private readonly read: () => DockPreview | undefined,
    private readonly enabled: () => boolean,
    private readonly padding: () => number,
  ) {}

  start(): void {
    this.active = true;
  }

  stop(): void {
    this.active = false;
    if (this.height) this.tui.requestRender();
    this.clear();
  }

  private clear(): void {
    this.height = 0;
    this.preview = undefined;
    this.text.setText("");
  }

  render(width: number): readonly string[] {
    const limit = Math.min(MAX_ROWS, Math.floor(this.tui.terminal.rows / 2));
    if (!this.active || !this.enabled() || width < 2 || limit < 2) {
      this.clear();
      return EMPTY;
    }

    const preview = this.read();
    const changedTask = preview !== undefined && preview.source !== this.preview?.source;
    // Keep showing the last output while tools fold or the next task has nothing to show.
    this.preview = preview ?? this.preview;
    if (!this.preview) return EMPTY;

    const pad = this.padding();
    if (pad !== this.outputPad) {
      this.outputPad = pad;
      this.text.setPaddingX(pad);
    }
    this.text.setText(this.preview.text);
    const lines = this.text.render(width);
    this.height = Math.min(limit, Math.max(this.height, lines.length + 1));
    const visible = this.height - 1;
    this.scroll.updateLayout(lines.length, visible, () => {});
    if (changedTask) this.scroll.scrollToEnd();
    const heading = " ".repeat(pad) + this.theme.fg("success", this.preview.label);
    const rows = lines.slice(this.scroll.scrollTop, this.scroll.scrollTop + visible);
    return [heading, ...rows, ...Array<string>(visible - rows.length).fill("")].map((line) =>
      this.theme.bg("toolPendingBg", truncateToWidth(line, width, "", true)),
    );
  }

  handleMouse(event: TuiMouseEvent) {
    if (event.type !== "wheel" || !event.wheelDelta || !this.height) return;
    this.scroll.scrollBy(event.wheelDelta);
    return { handled: true };
  }

  invalidate(): void {
    this.text.invalidate();
  }
}
