import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  CURRENT_SESSION_VERSION,
  parseSessionEntries,
  type ExtensionAPI,
  type ExtensionContext,
  type SessionEntry,
  type UsageRecord,
} from "@earendil-works/pi-coding-agent";
import { Data, Result, Schema } from "effect";
import type { SubagentUsageSummary, UnavailableChildUsage, UsageStats } from "./types";
import { addUsage, cloneUsage, zeroUsage } from "./usage";

type ReadonlySessionManager = ExtensionContext["sessionManager"];

const TokenFields = {
  input: Schema.Finite,
  output: Schema.Finite,
  cacheRead: Schema.Finite,
  cacheWrite: Schema.Finite,
};
const UsageStatsSchema = Schema.Struct({
  ...TokenFields,
  cost: Schema.Finite,
  turns: Schema.Finite,
});
const RecordedUsageSchema = Schema.Struct({
  ...TokenFields,
  totalTokens: Schema.Finite,
  cost: Schema.Struct({ ...TokenFields, total: Schema.Finite }),
});
// Only the financial projection is decoded; native conversation content stays opaque.
const AccountingEntrySchema = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  provider: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(
    Schema.Struct({
      role: Schema.String,
      provider: Schema.optionalKey(Schema.String),
      model: Schema.optionalKey(Schema.String),
      responseModel: Schema.optionalKey(Schema.String),
      usage: Schema.optionalKey(RecordedUsageSchema),
    }),
  ),
  usage: Schema.optionalKey(RecordedUsageSchema),
});
const ChildUsageReferenceSchema = Schema.Struct({
  childSessionId: Schema.String,
  name: Schema.String,
  sessionFile: Schema.optionalKey(Schema.String),
});
export type ChildUsageReference = typeof ChildUsageReferenceSchema.Type;
const ReferenceFields = { ...ChildUsageReferenceSchema.fields, parentSessionId: Schema.String };
const ChildUsageCheckpointSchema = Schema.Union([
  Schema.Struct({ ...ReferenceFields, version: Schema.Literal(1), usage: UsageStatsSchema }),
  Schema.Struct({ ...ReferenceFields, version: Schema.Literal(2) }),
]);
type ChildUsageCheckpoint = typeof ChildUsageCheckpointSchema.Type;
type LegacyCheckpoint = Extract<ChildUsageCheckpoint, { version: 1 }>;

export const CHILD_USAGE_ENTRY_TYPE = "subagent.child-usage";

const ChildAssistantKind = "pi-env.subagent.assistant";
const ChildUsageKind = "pi-env.subagent";

function childUsageKey(entry: SessionEntry): string | undefined {
  if (
    entry.type === "usage" &&
    (entry.kind === ChildAssistantKind || entry.kind === ChildUsageKind) &&
    typeof entry.note === "string"
  )
    return entry.note;
  return undefined;
}

function recordForEntry(entry: SessionEntry): Omit<UsageRecord, "note"> | undefined {
  if (entry.type === "usage") {
    return {
      kind: ChildUsageKind,
      provider: entry.provider,
      model: entry.model,
      usage: entry.usage,
    };
  }
  if (entry.type === "message" && entry.message.role === "assistant") {
    const { provider, responseModel, model, usage } = entry.message;
    return { kind: ChildAssistantKind, provider, model: responseModel ?? model, usage };
  }
  const usage =
    entry.type === "compaction" || entry.type === "branch_summary"
      ? entry.usage
      : entry.type === "message" && entry.message.role === "toolResult"
        ? entry.message.usage
        : undefined;
  // Pi's tool-result and summary entries carry usage but not its model identity.
  return usage && { kind: ChildUsageKind, provider: "subagent", model: "unattributed", usage };
}

function includeUsage(total: UsageStats, usage: UsageRecord["usage"], assistant: boolean): void {
  addUsage(total, { ...usage, cost: usage.cost.total, turns: assistant ? 1 : 0 });
}

function includeEntry(total: UsageStats, entry: SessionEntry): void {
  const record = recordForEntry(entry);
  if (record) includeUsage(total, record.usage, record.kind === ChildAssistantKind);
}

function usageFromEntries(entries: readonly SessionEntry[]): UsageStats {
  const total = zeroUsage();
  for (const entry of entries) includeEntry(total, entry);
  return total;
}

class UsageRecoveryFailed extends Data.TaggedError("UsageRecoveryFailed")<{ reason: string }> {}

const recoveryFailed = (reason: string) => Result.fail(new UsageRecoveryFailed({ reason }));

function recoverEntries(
  checkpoint: ChildUsageCheckpoint,
  parentFile: string,
): Result.Result<SessionEntry[], UsageRecoveryFailed> {
  const sessionFile = checkpoint.sessionFile;
  if (!sessionFile) return recoveryFailed("No saved child session reference");
  // Opening a native manager can repair or migrate its file. Parse without a writer.
  const content = Result.try({
    try: () => readFileSync(sessionFile, "utf8"),
    catch: (cause) =>
      new UsageRecoveryFailed({
        reason: cause instanceof Error ? cause.message : "Cannot read saved child history",
      }),
  });
  if (Result.isFailure(content)) return Result.fail(content.failure);
  const entries = parseSessionEntries(content.success);
  const header = entries[0];
  if (
    header?.type !== "session" ||
    header.version !== CURRENT_SESSION_VERSION ||
    header.id !== checkpoint.childSessionId ||
    typeof header.parentSession !== "string" ||
    resolve(header.parentSession) !== resolve(parentFile)
  )
    return recoveryFailed("Child session identity or parent reference mismatch");
  if (entries.length !== content.success.split("\n").filter((line) => line.trim()).length) {
    return recoveryFailed("Malformed child history");
  }
  const financial = Schema.decodeResult(Schema.Array(AccountingEntrySchema))(entries);
  if (
    Result.isFailure(financial) ||
    financial.success.some(
      (entry) =>
        (entry.type === "message" &&
          (!entry.message ||
            (entry.message.role === "assistant" &&
              (!entry.message.usage || !entry.message.provider || !entry.message.model)))) ||
        (entry.type === "usage" && (!entry.usage || !entry.provider || !entry.model)),
    )
  )
    return recoveryFailed("Invalid recorded usage in child history");
  return Result.succeed(entries.filter((entry): entry is SessionEntry => entry.type !== "session"));
}

export class SubagentUsageAccounting {
  private parent?: ReadonlySessionManager;
  private generation = 0;
  private readonly children = new Map<string, ChildUsageCheckpoint>();
  private readonly unavailable = new Map<string, UnavailableChildUsage>();
  private readonly billed = new Map<string, Set<string>>();

  constructor(private readonly pi: Pick<ExtensionAPI, "appendEntry" | "appendUsage">) {}

  start(parent: ReadonlySessionManager): ChildUsageReporter {
    this.generation++;
    this.parent = parent;
    this.children.clear();
    this.unavailable.clear();
    this.billed.clear();
    for (const entry of parent.getEntries()) {
      const key = childUsageKey(entry);
      if (key) {
        const separator = key.lastIndexOf(":");
        if (separator > 0) this.billedIds(key.slice(0, separator)).add(key.slice(separator + 1));
      }
      if (entry.type !== "custom" || entry.customType !== CHILD_USAGE_ENTRY_TYPE) continue;
      const decoded = Schema.decodeUnknownResult(ChildUsageCheckpointSchema)(entry.data);
      if (Result.isFailure(decoded)) {
        this.unavailable.set(`invalid:${entry.id}`, {
          name: "Unknown child",
          reason: `Invalid child-usage checkpoint ${entry.id}`,
        });
        continue;
      }
      const checkpoint = decoded.success;
      this.children.set(checkpoint.childSessionId, checkpoint);
    }
    const parentFile = parent.getSessionFile();
    if (parentFile) {
      for (const checkpoint of this.children.values()) {
        // Forks inherit a frozen projection, never a claim on the continuing child.
        if (checkpoint.parentSessionId !== parent.getSessionId()) continue;
        this.recover(checkpoint, parentFile);
      }
    }
    return this.childReporter();
  }

  private recover(checkpoint: ChildUsageCheckpoint, parentFile: string): void {
    const entries = recoverEntries(checkpoint, parentFile);
    const unavailable = (reason: string) => {
      const { childSessionId, name, sessionFile } = checkpoint;
      this.unavailable.set(childSessionId, { childSessionId, name, sessionFile, reason });
    };
    if (Result.isFailure(entries)) return unavailable(entries.failure.reason);
    if (checkpoint.version === 1) {
      const usage = usageFromEntries(entries.success);
      if (behindCheckpoint(checkpoint, usage))
        return unavailable("Saved child usage is behind its last known checkpoint");
      if (
        Object.keys(usage).some(
          (key) => usage[key as keyof UsageStats] !== checkpoint.usage[key as keyof UsageStats],
        )
      )
        this.save({ ...checkpoint, usage });
      return;
    }
    const sourceIds = new Set(entries.success.map((entry) => entry.id));
    if ([...this.billedIds(checkpoint.childSessionId)].some((id) => !sourceIds.has(id)))
      return unavailable("Saved child history is missing previously billed entries");
    this.bill(checkpoint.childSessionId, entries.success);
  }

  childReporter(): ChildUsageReporter {
    const parent = this.parent;
    const parentSessionId = parent?.getSessionId();
    const generation = this.generation;
    return (child, entries) => {
      if (
        !parent ||
        !parentSessionId ||
        this.parent !== parent ||
        this.generation !== generation ||
        parent.getSessionId() !== parentSessionId
      )
        return;
      if (!this.children.has(child.childSessionId))
        this.save({ ...child, version: 2, parentSessionId });
      this.bill(child.childSessionId, entries);
      this.unavailable.delete(child.childSessionId);
    };
  }

  summary(): SubagentUsageSummary {
    const parent = zeroUsage();
    const children = zeroUsage();
    for (const entry of this.parent?.getEntries() ?? []) {
      if (entry.type === "usage" && childUsageKey(entry)) {
        includeUsage(children, entry.usage, entry.kind === ChildAssistantKind);
      } else includeEntry(parent, entry);
    }
    for (const snapshot of this.children.values())
      if (snapshot.version === 1) addUsage(children, snapshot.usage);
    return {
      parent,
      children,
      total: addUsage(cloneUsage(parent), children),
      childCount: new Set([...this.children.keys(), ...this.billed.keys()]).size,
      unavailableChildren: [...this.unavailable.values()].map((child) => ({ ...child })),
    };
  }

  private billedIds(childSessionId: string): Set<string> {
    let ids = this.billed.get(childSessionId);
    if (!ids) this.billed.set(childSessionId, (ids = new Set()));
    return ids;
  }

  private bill(childSessionId: string, entries: readonly SessionEntry[]): void {
    const billed = this.billedIds(childSessionId);
    for (const entry of entries) {
      if (billed.has(entry.id)) continue;
      const record = recordForEntry(entry);
      if (!record) continue;
      const note = `${childSessionId}:${entry.id}`;
      try {
        this.pi.appendUsage({ ...record, note });
      } catch (error) {
        // Pi notifies listeners after appending. A listener failure must not replay the charge.
        if (!this.parent?.getEntries().some((entry) => childUsageKey(entry) === note)) throw error;
      }
      billed.add(entry.id);
    }
  }

  private save(checkpoint: ChildUsageCheckpoint): void {
    this.pi.appendEntry(CHILD_USAGE_ENTRY_TYPE, checkpoint);
    this.children.set(checkpoint.childSessionId, checkpoint);
  }
}

export type ChildUsageReporter = (
  child: ChildUsageReference,
  entries: readonly SessionEntry[],
) => void;

function behindCheckpoint(checkpoint: LegacyCheckpoint, usage: UsageStats): boolean {
  return Object.keys(checkpoint.usage).some(
    (key) => usage[key as keyof UsageStats] < checkpoint.usage[key as keyof UsageStats],
  );
}
