import { LIVE_OUTPUT_LINES } from "./live-tool-tail";

/** Hold the document's trailing space across automatic folds. */
export class LiveLane {
  private width = 0;
  private capacity = LIVE_OUTPUT_LINES;
  private floor = 0;
  private used = false;
  private cached:
    | {
        body: readonly string[];
        preview: readonly string[];
        lines: readonly string[];
      }
    | undefined;

  start(): void {
    this.used = true;
  }

  resetLayout(): void {
    this.floor = 0;
    this.cached = undefined;
  }

  reset(): void {
    this.used = false;
    this.resetLayout();
  }

  paint(
    width: number,
    body: readonly string[],
    preview: readonly string[],
    terminalRows = LIVE_OUTPUT_LINES * 2,
    following = true,
  ): readonly string[] {
    if (!this.used) return body;
    const capacity = Math.min(LIVE_OUTPUT_LINES, Math.floor(terminalRows / 2));
    if (width !== this.width || capacity !== this.capacity) {
      this.width = width;
      this.capacity = capacity;
      this.resetLayout();
    }
    if (capacity < 1) return body;
    const height = Math.max(this.floor, body.length + capacity);
    // Manually opened details must not become permanently reserved scrollback when closed.
    if (following) this.floor = height;
    if (this.cached?.body === body && this.cached.preview === preview) return this.cached.lines;
    const tail = preview.slice(-capacity);
    const blanks = Array<string>(height - body.length - tail.length).fill("");
    const lines = body.concat(tail, blanks);
    this.cached = { body, preview, lines };
    return lines;
  }
}
