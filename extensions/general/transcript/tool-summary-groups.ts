import type {
  ExtensionAPI,
  ExtensionContext,
  MessageEndEvent,
  SessionEntry,
} from "@earendil-works/pi-coding-agent";
import { MouseRegion, type Component } from "@earendil-works/pi-tui";

type Message = MessageEndEvent["message"];
type Membership = { run: string[]; index: number; batch: { start: number; end: number } };
type Summary = { component: Component; hasImage: boolean };
type VisibleNotices = () => boolean;
type RowPlacement = {
  separateRow?: (id: string) => boolean;
  projecting?: () => boolean;
};
const EMPTY_ROWS: readonly string[] = [];
type SessionHistory = Pick<
  ExtensionContext["sessionManager"],
  "buildContextEntries" | "getLeafId" | "getEntry"
>;

function closesRun(entry: SessionEntry): boolean {
  switch (entry.type) {
    case "compaction":
    case "branch_summary":
    case "custom":
      return true;
    case "custom_message":
      return entry.display;
    case "message":
      return entry.message.role !== "assistant" && entry.message.role !== "toolResult";
    default:
      return false;
  }
}

/** Grouping changes how native rows are drawn, not tool execution history. */
export class ToolSummaryGroups {
  private members = new Map<string, Membership>();
  private ambiguousIds = new Set<string>();
  private summaries = new Map<string, Summary>();
  private tail: string[] | undefined;
  private observedLeafId: string | null = null;
  private expanded: () => boolean = () => true;
  private noticesThisFrame: boolean | undefined;

  constructor(
    private readonly visibleNotices: VisibleNotices,
    private readonly placement: RowPlacement = {},
  ) {}

  setExpansionSource(expanded: () => boolean): void {
    this.expanded = expanded;
  }

  breakRun(): void {
    this.tail = undefined;
  }

  observe(message: Message): void {
    switch (message.role) {
      case "toolResult":
        return;
      case "assistant":
        this.observeAssistant(message);
        return;
      default:
        this.breakRun();
    }
  }

  private observeAssistant(message: Extract<Message, { role: "assistant" }>): void {
    const abnormal = message.stopReason !== "toolUse";
    const ids: string[] = [];
    for (const part of message.content) {
      if (part.type === "toolCall") ids.push(part.id);
    }
    // Prose ends the preceding run; the calls below it start the next one.
    if (abnormal || ids.length === 0 || message.content.length !== ids.length) this.breakRun();
    if (!ids.length) return;
    const run = (this.tail ??= []);
    const batch = { start: run.length, end: run.length + ids.length };
    for (const id of ids) {
      // A provider may reuse IDs after a call settles. Neither occurrence can then
      // borrow a renderer by ID; leave both native rows in their original slots.
      if (this.members.has(id)) this.ambiguousIds.add(id);
      this.members.set(id, { run, index: run.length, batch });
      run.push(id);
    }
    if (abnormal) this.breakRun();
  }

  replay(session: SessionHistory): void {
    this.members.clear();
    this.ambiguousIds.clear();
    this.breakRun();
    for (const entry of session.buildContextEntries()) {
      if (entry.type === "message") this.observe(entry.message);
      else if (closesRun(entry)) this.breakRun();
    }
    this.observedLeafId = session.getLeafId();
    for (const id of this.summaries.keys()) {
      if (!this.members.has(id)) this.summaries.delete(id);
    }
  }

  observeCommittedEntries(session: SessionHistory): void {
    const leafId = session.getLeafId();
    // Entries appended at a turn boundary can be visible without a message event.
    for (let id = leafId; id !== null && id !== this.observedLeafId;) {
      const entry = session.getEntry(id);
      if (!entry || closesRun(entry)) {
        this.breakRun();
        break;
      }
      id = entry.parentId;
    }
    this.observedLeafId = leafId;
  }

  setImageBoundary(id: string, hasImage: boolean): void {
    const summary = this.summaries.get(id);
    if (summary) summary.hasImage = hasImage;
  }

  isProjecting(): boolean {
    return this.placement.projecting?.() === true;
  }

  row(id: string, component: Component): Component {
    this.summaries.set(id, { component, hasImage: this.summaries.get(id)?.hasImage ?? false });
    let projected = false;
    return new MouseRegion(
      {
        render: (width) => {
          projected = this.isProjecting();
          return projected ? component.render(width) : this.render(id, component, width);
        },
        invalidate: () => component.invalidate(),
      },
      // A projected row represents one call. Let Pi handle clicks after that frame has painted.
      (event) =>
        !projected && !this.expanded() && event.type === "click" && event.button === "left"
          ? { handled: true }
          : undefined,
    );
  }

  private render(id: string, component: Component, width: number): readonly string[] {
    const member = this.members.get(id);
    if (!member || member.run.length === 1 || this.expanded() || !this.groupable(id)) {
      return component.render(width);
    }
    const { run, index, batch } = member;
    const canCross = run.length === batch.end - batch.start || this.canCrossMessages();
    if (index > (canCross ? 0 : batch.start) && this.groupable(run[index - 1])) return EMPTY_ROWS;
    const end = canCross ? run.length : batch.end;
    const lines: string[] = [];
    for (let i = index; i < end; i++) {
      const summary = this.groupable(run[i]);
      if (!summary) break;
      lines.push(...summary.component.render(width));
    }
    return lines;
  }

  private canCrossMessages(): boolean {
    // Host-generated notices are not transcript entries. When they can be shown, group
    // only siblings. Sample settings once per synchronous render pass, not once per row.
    if (this.noticesThisFrame === undefined) {
      this.noticesThisFrame = this.visibleNotices();
      queueMicrotask(() => {
        this.noticesThisFrame = undefined;
      });
    }
    return !this.noticesThisFrame;
  }

  private groupable(id: string): Summary | undefined {
    if (this.ambiguousIds.has(id) || this.placement.separateRow?.(id)) return undefined;
    const summary = this.summaries.get(id);
    return summary?.hasImage ? undefined : summary;
  }
}

export function bindToolSummaryGroups(
  pi: Pick<ExtensionAPI, "on" | "getSettings">,
  placement: RowPlacement,
): ToolSummaryGroups {
  const groups = new ToolSummaryGroups(() => {
    const notices = pi.getSettings().notices;
    return (
      notices?.cacheMisses === true ||
      notices?.cacheWarming === true ||
      notices?.reasoningDrops === true
    );
  }, placement);
  let interactive = false;
  pi.on("session_start", (_event, ctx) => {
    interactive = ctx.mode === "tui";
    groups.setExpansionSource(() => !interactive || ctx.ui.getToolsExpanded());
    if (interactive) groups.replay(ctx.sessionManager);
  });
  pi.on("session_tree", (_event, ctx) => {
    if (interactive) groups.replay(ctx.sessionManager);
  });
  pi.on("session_compact", (_event, ctx) => {
    if (!interactive) return;
    groups.replay(ctx.sessionManager);
    // Live Pi appends the compaction summary below the retained rows.
    groups.breakRun();
  });
  pi.on("session_compact_failed", () => groups.breakRun());
  pi.on("agent_start", () => groups.breakRun());
  pi.on("message_start", ({ message }) => {
    if (message.role === "custom" || message.role === "user") groups.breakRun();
  });
  pi.on("message_end", ({ message }, ctx) => {
    if (!interactive) return;
    if (message.role === "assistant") groups.observeCommittedEntries(ctx.sessionManager);
    groups.observe(message);
  });
  return groups;
}
