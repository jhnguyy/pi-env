export const LIVE_LANE_LINES = 15;

/** Hold the document's trailing space across automatic folds. */
export class LiveLane {
  private width = 0;
  private capacity = LIVE_LANE_LINES;
  private floor = 0;
  private phase: "inactive" | "work" | "prose" = "inactive";
  private cached:
    | {
        body: readonly string[];
        preview: readonly string[];
        lines: readonly string[];
        room: number;
      }
    | undefined;

  start(): void {
    this.phase = "work";
  }

  fillWithProse(): void {
    if (this.phase !== "inactive") this.phase = "prose";
  }

  resetLayout(): void {
    this.floor = 0;
    this.cached = undefined;
  }

  reset(): void {
    this.phase = "inactive";
    this.resetLayout();
  }

  paint(
    width: number,
    body: readonly string[],
    preview: readonly string[],
    terminalRows = LIVE_LANE_LINES * 2,
    following = true,
  ): readonly string[] {
    if (this.phase === "inactive") return body;
    const capacity = Math.min(LIVE_LANE_LINES, Math.floor(terminalRows / 2));
    if (width !== this.width || capacity !== this.capacity) {
      this.width = width;
      this.capacity = capacity;
      this.resetLayout();
    }
    if (capacity < 1) return body;
    const room = this.phase === "work" ? capacity : 0;
    const height = Math.max(this.floor, body.length + room);
    // Manually opened details must not become permanently reserved scrollback when closed.
    if (following) this.floor = height;
    if (
      this.cached?.body === body &&
      this.cached.preview === preview &&
      this.cached.room === room
    ) {
      return this.cached.lines;
    }
    const tail = room ? preview.slice(-room) : [];
    const lines = body.concat(
      Array<string>(height - body.length - room).fill(""),
      tail,
      Array<string>(room - tail.length).fill(""),
    );
    this.cached = { body, preview, lines, room };
    return lines;
  }
}
