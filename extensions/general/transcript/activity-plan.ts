export type ActivityKind = "boundary" | "user" | "update" | "answer" | "interrupted" | "work";
export type WorkCounts = Partial<Record<"tools" | "failed" | "thoughts", number>>;

export type ActivityRow<Row> = { row: Row } & (
  | { kind: Exclude<ActivityKind, "work"> }
  | { kind: "work"; counts: WorkCounts }
);

export type ActivitySlot<Row> =
  | ActivityRow<Row>
  | { kind: "fold"; summary: string; rows: readonly Row[] };

type Work<Row> = Extract<ActivityRow<Row>, { kind: "work" }>;

function summarize(rows: readonly Work<unknown>[]): string {
  let tools = 0;
  let failed = 0;
  let thoughts = 0;
  for (const { counts } of rows) {
    tools += counts.tools ?? 0;
    failed += counts.failed ?? 0;
    thoughts += counts.thoughts ?? 0;
  }
  return [
    tools ? `${tools} ${tools === 1 ? "tool" : "tools"}` : "",
    failed ? `${failed} failed` : "",
    thoughts ? `${thoughts} ${thoughts === 1 ? "thought" : "thoughts"}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** Fold answered work only after a newer request, without moving it across a notice. */
export function planActivity<Row>(rows: readonly ActivityRow<Row>[]): ActivitySlot<Row>[] {
  const reversed: ActivitySlot<Row>[] = [];
  let pending: Work<Row>[] = [];
  let canFold = false;
  let hasLaterRequest = false;
  const flush = () => {
    if (!pending.length) return;
    const summary = summarize(pending);
    if (summary)
      reversed.push({ kind: "fold", summary, rows: pending.reverse().map(({ row }) => row) });
    else for (const work of pending) reversed.push(work);
    pending = [];
  };
  for (let i = rows.length - 1; i >= 0; i--) {
    const entry = rows[i];
    if (entry.kind === "work" && canFold) {
      pending.push(entry);
      continue;
    }
    flush();
    reversed.push(entry);
    if (entry.kind === "answer") canFold = hasLaterRequest;
    else if (entry.kind === "user") {
      hasLaterRequest = true;
      canFold = false;
    } else if (entry.kind === "interrupted") canFold = false;
  }
  flush();
  return reversed.reverse();
}
