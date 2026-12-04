/** DiagnosticsCache — manages per-URI diagnostic state and waiter queues. */

import { Clock, Deferred, Effect } from "effect";
import type { DiagnosticItem } from "./protocol";

const DIAG_WAIT_TIMEOUT_MS = 2_500;
const DIAG_SETTLE_MS = 2_000;

type DocumentDiagnostics = {
  items?: DiagnosticItem[];
  revision: number;
  settled: boolean;
  closed: boolean;
  waiters: Set<Deferred.Deferred<void>>;
};

export class DiagnosticsCache {
  private documents = new Map<string, DocumentDiagnostics>();

  get pendingWaiterCount(): number {
    return [...this.documents.values()].reduce((count, doc) => count + doc.waiters.size, 0);
  }

  publish(uri: string, items: DiagnosticItem[]): void {
    const doc = this.document(uri);
    doc.items = items;
    doc.revision++;
    doc.settled = false;
    this.wake(doc);
  }

  waitForSettledEffect = Effect.fnUntraced(function* (
    this: DiagnosticsCache,
    uri: string,
    settleMs = DIAG_SETTLE_MS,
    timeoutMs = DIAG_WAIT_TIMEOUT_MS,
  ) {
    const doc = this.document(uri);
    if (doc.items === undefined) yield* this.waitForChange(doc, doc.revision, timeoutMs);
    // Preserve the maximum of the former whole polling intervals, without overshooting it.
    const deadline = (yield* Clock.currentTimeMillis) + Math.ceil(timeoutMs / settleMs) * settleMs;
    while (!doc.closed && !doc.settled) {
      const remaining = deadline - (yield* Clock.currentTimeMillis);
      if (remaining <= 0) break;
      const revision = doc.revision;
      yield* this.waitForChange(doc, revision, Math.min(settleMs, remaining));
      if (doc.revision === revision) break;
    }
    doc.settled = true;
  });

  get(uri: string): DiagnosticItem[] {
    return this.documents.get(uri)?.items ?? [];
  }

  delete(uri: string): void {
    const doc = this.documents.get(uri);
    if (!doc) return;
    this.documents.delete(uri);
    doc.closed = true;
    this.wake(doc);
  }

  clear(): void {
    for (const uri of this.documents.keys()) this.delete(uri);
  }

  private document(uri: string): DocumentDiagnostics {
    let doc = this.documents.get(uri);
    if (!doc) {
      doc = { revision: 0, settled: false, closed: false, waiters: new Set() };
      this.documents.set(uri, doc);
    }
    return doc;
  }

  private waitForChange(doc: DocumentDiagnostics, revision: number, timeoutMs: number) {
    return Effect.acquireUseRelease(
      Effect.sync(() => {
        if (doc.closed || doc.revision !== revision) return undefined;
        const waiter = Deferred.makeUnsafe<void>();
        doc.waiters.add(waiter);
        return waiter;
      }),
      (waiter) =>
        waiter
          ? Deferred.await(waiter).pipe(Effect.timeoutOption(timeoutMs), Effect.asVoid)
          : Effect.void,
      (waiter) =>
        Effect.sync(() => {
          if (waiter) doc.waiters.delete(waiter);
        }),
    );
  }

  private wake(doc: DocumentDiagnostics): void {
    const waiters = doc.waiters;
    doc.waiters = new Set();
    for (const waiter of waiters) Deferred.doneUnsafe(waiter, Effect.void);
  }
}
