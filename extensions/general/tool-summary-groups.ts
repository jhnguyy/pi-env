import type { ExtensionAPI, MessageEndEvent, SessionEntry } from "@earendil-works/pi-coding-agent";
import { MouseRegion, type Component } from "@earendil-works/pi-tui";

type Message = MessageEndEvent["message"];
type Membership = { run: string[]; runIndex: number; batch: string[]; batchIndex: number };
type Summary = { component: Component; hasImage: boolean };
type VisibleNotices = () => boolean;

/** An opt-in view of the same native rows, not a source of tool execution history. */
export class ToolSummaryGroups {
  private members = new Map<string, Membership>();
  private ambiguousIds = new Set<string>();
  private summaries = new Map<string, Summary>();
  private tail: string[] | undefined;
  private expanded: () => boolean = () => true;
  private noticesThisFrame: boolean | undefined;

  constructor(private readonly visibleNotices: VisibleNotices) {}

  setExpansionSource(expanded: () => boolean): void {
    this.expanded = expanded;
  }

  breakRun(): void {
    this.tail = undefined;
  }

  observe(message: Message): void {
    if (message.role === "toolResult") return;
    if (message.role !== "assistant") {
      this.breakRun();
      return;
    }
    const abnormal = message.stopReason !== "toolUse";
    const batch = message.content.flatMap((part) => (part.type === "toolCall" ? [part.id] : []));
    // Pi draws the assistant message before its tool rows. Prose closes the old run,
    // but the calls below it already belong to the new run.
    if (abnormal || batch.length === 0 || message.content.length !== batch.length) this.breakRun();
    for (const [batchIndex, id] of batch.entries()) {
      // A provider may reuse IDs after a call settles. Neither occurrence can then
      // borrow a renderer by ID; leave both native rows in their original slots.
      if (this.members.has(id)) this.ambiguousIds.add(id);
      const run = (this.tail ??= []);
      this.members.set(id, { run, runIndex: run.length, batch, batchIndex });
      run.push(id);
    }
    if (abnormal) this.breakRun();
  }

  replay(entries: readonly SessionEntry[]): void {
    this.members.clear();
    this.ambiguousIds.clear();
    this.breakRun();
    for (const entry of entries) {
      if (entry.type === "message") this.observe(entry.message);
      else this.breakRun();
    }
    for (const id of this.summaries.keys()) {
      if (!this.members.has(id)) this.summaries.delete(id);
    }
  }

  setImageBoundary(id: string, hasImage: boolean): void {
    const summary = this.summaries.get(id);
    if (summary) summary.hasImage = hasImage;
  }

  row(id: string, component: Component): Component {
    this.summaries.set(id, { component, hasImage: this.summaries.get(id)?.hasImage ?? false });
    return new MouseRegion(
      {
        render: (width) => this.render(id, component, width),
        invalidate: () => component.invalidate(),
      },
      (event) =>
        !this.expanded() && event.type === "click" && event.button === "left"
          ? { handled: true }
          : undefined,
    );
  }

  private render(id: string, component: Component, width: number): readonly string[] {
    const member = this.members.get(id);
    if (!member || this.expanded() || !this.groupable(id)) return component.render(width);
    const canCross = this.canCrossMessages();
    const ids = canCross ? member.run : member.batch;
    const index = canCross ? member.runIndex : member.batchIndex;
    if (index > 0 && this.groupable(ids[index - 1])) return [];
    const lines: string[] = [];
    for (let i = index; i < ids.length; i++) {
      const summary = this.groupable(ids[i]);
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
    if (this.ambiguousIds.has(id)) return undefined;
    const summary = this.summaries.get(id);
    return summary?.hasImage ? undefined : summary;
  }
}

export function bindToolSummaryGroups(
  pi: Pick<ExtensionAPI, "on" | "getSettings">,
): ToolSummaryGroups {
  const groups = new ToolSummaryGroups(() => {
    const notices = pi.getSettings().notices;
    return notices?.cacheMisses === true || notices?.reasoningDrops === true;
  });
  let interactive = false;
  pi.on("session_start", (_event, ctx) => {
    interactive = ctx.mode === "tui";
    groups.setExpansionSource(() => !interactive || ctx.ui.getToolsExpanded());
    if (interactive) groups.replay(ctx.sessionManager.buildContextEntries());
  });
  pi.on("session_tree", (_event, ctx) => {
    if (interactive) groups.replay(ctx.sessionManager.buildContextEntries());
  });
  pi.on("session_compact", (_event, ctx) => {
    if (interactive) groups.replay(ctx.sessionManager.buildContextEntries());
  });
  pi.on("agent_start", () => groups.breakRun());
  pi.on("message_start", ({ message }) => {
    if (message.role === "custom" || message.role === "user") groups.breakRun();
  });
  pi.on("message_end", ({ message }) => {
    if (interactive) groups.observe(message);
  });
  return groups;
}
