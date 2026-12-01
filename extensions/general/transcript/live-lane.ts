export const LIVE_LANE_LINES = 15;
const NO_PREVIEW: readonly string[] = [];

/** Hold the document's trailing space across automatic folds. */
export class LiveLane {
  private width = 0;
  private capacity = LIVE_LANE_LINES;
  private floor = 0;
  private proseTop = 0;
  private handoffBottom = 0;
  private phase: "inactive" | "work" | "prose" = "inactive";
  private cached:
    | {
        body: readonly string[];
        preview: readonly string[];
        lines: readonly string[];
        height: number;
      }
    | undefined;

  start(): void {
    this.phase = "work";
  }

  fillWithProse(): void {
    if (this.phase === "work") this.phase = "prose";
  }

  hasProseAnchor(): boolean {
    return this.phase === "prose" && this.proseTop > 0;
  }

  resetLayout(): void {
    this.floor = 0;
    this.proseTop = 0;
    this.handoffBottom = 0;
    this.cached = undefined;
  }

  reset(): void {
    this.phase = "inactive";
    this.resetLayout();
  }

  private syncGeometry(width: number, terminalRows: number): void {
    const capacity = Math.min(LIVE_LANE_LINES, Math.floor(terminalRows / 2));
    if (width === this.width && capacity === this.capacity) return;
    this.width = width;
    this.capacity = capacity;
    this.resetLayout();
  }

  prosePadding(
    width: number,
    terminalRows: number,
    precedingRows: number,
    { following, height }: { following: boolean; height: number },
  ): number {
    this.syncGeometry(width, terminalRows);
    if (!this.hasProseAnchor()) return 0;
    if (following) this.proseTop = Math.max(this.proseTop, this.handoffBottom - height);
    return Math.max(0, this.proseTop - precedingRows);
  }

  paint(
    width: number,
    body: readonly string[],
    preview: readonly string[],
    terminalRows = LIVE_LANE_LINES * 2,
    following = true,
    viewportHeight = Infinity,
  ): readonly string[] {
    if (this.phase === "inactive") return body;
    this.syncGeometry(width, terminalRows);
    if (this.capacity < 1) return body;
    const room = this.phase === "work" ? this.capacity : 0;
    const height = Math.max(this.floor, body.length + room);
    // Manually opened details must not become permanently reserved scrollback when closed.
    if (following) {
      this.floor = height;
      if (room) {
        this.handoffBottom = height;
        this.proseTop = height - Math.min(room, viewportHeight);
      }
    }
    const tail = room ? preview : NO_PREVIEW;
    if (
      this.cached?.body === body &&
      this.cached.preview === tail &&
      this.cached.height === height
    ) {
      return this.cached.lines;
    }
    const displayed = tail.slice(-room);
    const blanks = Array<string>(height - body.length - displayed.length).fill("");
    const lines = body.concat(blanks, displayed);
    this.cached = { body, preview: tail, height, lines };
    return lines;
  }
}
