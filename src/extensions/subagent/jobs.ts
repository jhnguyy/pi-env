/** Session-scoped asynchronous subagent jobs with bounded retention and shared admission. */

import { randomUUID } from "node:crypto";
import { truncateHead } from "@earendil-works/pi-coding-agent";
import { Cause, Deferred, Effect } from "effect";

import type { ToolingTelemetryRuntime } from "../../packages/telemetry/tooling";
import { utf8Prefix } from "../../packages/text/utf8-prefix";
import { DEFAULT_SUBAGENT_CONFIG, type SubagentRuntimeConfig } from "./config";
import {
  getOrCreateSubagentRunSupervisor,
  SubagentAdmissionError,
  type SubagentRunSupervisor,
} from "./control";
import { SubagentJobWaitInterrupted } from "./errors";
import {
  runResolvedSubagentEffect,
  type ResolvedSubagentRun,
  type RunSubagentOptions,
  type SubagentParentContext,
} from "./execute";
import {
  SubagentJobStatus,
  type SubagentDetails,
  type SubagentJobStatus as SubagentJobStatusValue,
} from "./types";
import { formatUsageCompact, SubagentUsageMode } from "./usage";

export { SubagentJobStatus } from "./types";

export interface SubagentJob {
  readonly id: string;
  readonly name: string;
  readonly task: string;
  readonly cwd: string;
  status: SubagentJobStatusValue;
  latestDetails?: SubagentDetails;
  resultText?: string;
  resultTruncated?: boolean;
  errorMessage?: string;
  readonly done: Deferred.Deferred<void>;
  readonly controller: AbortController;
  readonly createdAt: string;
  finishedAt?: string;
}

export type SubagentJobsChanged = (jobs: readonly SubagentJob[]) => void;

function failureFromCause(cause: Cause.Cause<unknown>): unknown {
  for (const reason of cause.reasons) {
    if (Cause.isFailReason(reason)) return reason.error;
  }
  return undefined;
}

function safeJobFailureMessage(error: unknown): string {
  if (error instanceof SubagentAdmissionError) return error.message;
  if (typeof error === "object" && error !== null && "_tag" in error) {
    const tag = String(error._tag);
    if (/^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(tag)) return tag;
  }
  return "SubagentJobFailed";
}

export function isActiveJobStatus(status: SubagentJobStatusValue): boolean {
  return (
    status === SubagentJobStatus.Queued ||
    status === SubagentJobStatus.Running ||
    status === SubagentJobStatus.Cancelling
  );
}

function boundedBytes(text: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return { text, truncated: false };
  }
  const suffix = "\n\n[Output truncated. Read the child session for the complete transcript.]";
  const suffixBytes = Buffer.byteLength(suffix, "utf8");
  if (maxBytes <= suffixBytes) {
    return { text: utf8Prefix(suffix.trimStart(), maxBytes).text, truncated: true };
  }
  const contentBudget = maxBytes - suffixBytes;
  const bounded = truncateHead(text, { maxBytes: contentBudget, maxLines: 2_000 });
  const content = bounded.firstLineExceedsLimit
    ? utf8Prefix(text, contentBudget).text
    : bounded.content;
  return {
    text: bounded.truncated ? `${content}${suffix}` : content,
    truncated: bounded.truncated,
  };
}

function boundedText(
  text: string,
  config: SubagentRuntimeConfig,
): { text: string; truncated: boolean } {
  return boundedBytes(text, config.maxResultBytes);
}

function boundedTask(task: string): string {
  const bounded = truncateHead(task, { maxBytes: 4 * 1024, maxLines: 100 });
  return bounded.firstLineExceedsLimit ? utf8Prefix(task, 4 * 1024).text : bounded.content;
}

function sanitizeDetails(
  details: SubagentDetails,
  resultText: string,
  config: SubagentRuntimeConfig,
): SubagentDetails {
  return {
    ...details,
    task: boundedTask(details.task),
    finalOutput: resultText,
    errorMessage: details.errorMessage
      ? boundedBytes(details.errorMessage, config.maxResultBytes).text
      : details.errorMessage,
  };
}

/** Job state around the session supervisor, which owns all admission and concurrency. */
export class SubagentJobManager {
  private readonly jobs = new Map<string, SubagentJob>();
  private readonly supervisor: SubagentRunSupervisor;
  private shutdownStarted = false;
  private shutdownPromise: Promise<void> | undefined;

  constructor(
    private readonly onChildUsage?: RunSubagentOptions["onChildUsage"],
    private readonly telemetryRuntime?: ToolingTelemetryRuntime,
    private readonly config: SubagentRuntimeConfig = { ...DEFAULT_SUBAGENT_CONFIG },
    supervisor?: SubagentRunSupervisor,
    private readonly onJobsChanged?: SubagentJobsChanged,
  ) {
    this.supervisor =
      supervisor ?? getOrCreateSubagentRunSupervisor(`jobs-${randomUUID()}`, this.config);
  }

  start(run: ResolvedSubagentRun, ctx: SubagentParentContext): SubagentJob {
    const id = randomUUID();
    const done = Deferred.makeUnsafe<void>();
    const controller = new AbortController();
    const rejected = this.shutdownStarted;
    const job: SubagentJob = {
      id,
      name: run.name,
      task: boundedTask(run.task),
      cwd: run.cwd,
      status: rejected ? SubagentJobStatus.Rejected : SubagentJobStatus.Queued,
      errorMessage: rejected ? "Parent subagent session is shutting down." : undefined,
      done,
      controller,
      createdAt: new Date().toISOString(),
      finishedAt: rejected ? new Date().toISOString() : undefined,
    };
    this.jobs.set(id, job);
    if (rejected) {
      this.finish(job);
      return job;
    }
    this.notifyJobsChanged();

    // Jobs belong to the session, not the parent tool call; shutdown cancels and awaits them.
    Effect.runFork(this.runEffect(job, run, ctx));
    return job;
  }

  get(id: string): SubagentJob | undefined {
    return this.jobs.get(id);
  }

  list(): SubagentJob[] {
    return [...this.jobs.values()];
  }

  waitEffect(
    id: string,
    signal?: AbortSignal,
  ): Effect.Effect<SubagentJob | undefined, SubagentJobWaitInterrupted> {
    const job = this.jobs.get(id);
    if (!job) return Effect.undefined;
    const waitForDone = Deferred.await(job.done).pipe(Effect.as(job));
    if (!signal) return waitForDone;

    return Effect.raceFirst(
      waitForDone,
      Effect.callback<never, SubagentJobWaitInterrupted>((resume) => {
        if (signal.aborted) {
          resume(Effect.fail(new SubagentJobWaitInterrupted({ jobId: id })));
          return;
        }
        const onAbort = () => resume(Effect.fail(new SubagentJobWaitInterrupted({ jobId: id })));
        signal.addEventListener("abort", onAbort, { once: true });
        return Effect.sync(() => signal.removeEventListener("abort", onAbort));
      }),
    );
  }

  wait(id: string, signal?: AbortSignal): Promise<SubagentJob | undefined> {
    return Effect.runPromise(this.waitEffect(id, signal));
  }

  cancel(id: string): SubagentJob | undefined {
    const job = this.jobs.get(id);
    if (!job) return undefined;
    switch (job.status) {
      case SubagentJobStatus.Queued:
        job.status = SubagentJobStatus.Cancelled;
        job.finishedAt = new Date().toISOString();
        job.errorMessage = "Cancelled before launch.";
        job.controller.abort();
        this.finish(job);
        break;
      case SubagentJobStatus.Running:
        job.status = SubagentJobStatus.Cancelling;
        job.controller.abort();
        this.notifyJobsChanged();
        break;
      case SubagentJobStatus.Cancelling:
      case SubagentJobStatus.Cancelled:
      case SubagentJobStatus.Completed:
      case SubagentJobStatus.Failed:
      case SubagentJobStatus.Interrupted:
      case SubagentJobStatus.Rejected:
        break;
    }
    return job;
  }

  async settle(): Promise<void> {
    for (const job of this.jobs.values()) this.cancel(job.id);
    await Effect.runPromise(
      Effect.forEach([...this.jobs.values()], (job) => Deferred.await(job.done), { discard: true }),
    );
  }

  shutdown(): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shutdownStarted = true;
    this.shutdownPromise = this.settle();
    return this.shutdownPromise;
  }

  private runEffect(
    job: SubagentJob,
    run: ResolvedSubagentRun,
    ctx: SubagentParentContext,
  ): Effect.Effect<void> {
    const onAdmitted = () => {
      if (job.status !== SubagentJobStatus.Queued) return;
      job.status = SubagentJobStatus.Running;
      this.notifyJobsChanged();
    };
    const onUsage = (details: SubagentDetails) => {
      job.latestDetails = sanitizeDetails(details, job.resultText ?? "", this.config);
    };
    const options: RunSubagentOptions = {
      signal: job.controller.signal,
      executionMode: SubagentUsageMode.Async,
      runId: job.id,
      supervisor: this.supervisor,
      telemetryRuntime: this.telemetryRuntime,
      sessionStorage: this.config.sessionStorage,
      onAdmitted,
      onUsage,
      onChildUsage: this.onChildUsage,
    };
    const execution = runResolvedSubagentEffect(run, ctx, options);

    return Effect.ensuring(
      Effect.match(Effect.sandbox(execution), {
        onSuccess: (result) => {
          if (job.status === SubagentJobStatus.Cancelled) return;
          const bounded = boundedText(
            result.content
              .filter(
                (part): part is Extract<typeof part, { type: "text" }> => part.type === "text",
              )
              .map((part) => part.text)
              .join("\n"),
            this.config,
          );
          job.resultText = bounded.text;
          job.resultTruncated = bounded.truncated;
          const { details } = result;
          job.latestDetails = sanitizeDetails(details, bounded.text, this.config);
          if (job.controller.signal.aborted) {
            job.status = SubagentJobStatus.Cancelled;
          } else if (details.stopReason === "aborted") {
            job.status = SubagentJobStatus.Interrupted;
            if (job.latestDetails.errorMessage) job.errorMessage = job.latestDetails.errorMessage;
          } else if (details.isError) {
            job.status = SubagentJobStatus.Failed;
            job.errorMessage = boundedBytes(
              details.errorMessage || details.stopReason || "SubagentJobFailed",
              this.config.maxResultBytes,
            ).text;
          } else {
            job.status = SubagentJobStatus.Completed;
          }
        },
        onFailure: (cause) => {
          if (job.status === SubagentJobStatus.Cancelled) return;
          const error = failureFromCause(cause);
          if (job.controller.signal.aborted) {
            job.status = SubagentJobStatus.Cancelled;
          } else if (error instanceof SubagentAdmissionError) {
            job.status = SubagentJobStatus.Rejected;
          } else {
            job.status = SubagentJobStatus.Failed;
          }
          job.errorMessage = safeJobFailureMessage(error);
        },
      }),
      Effect.sync(() => {
        if (!isActiveJobStatus(job.status) && job.finishedAt) return;
        if (
          job.status === SubagentJobStatus.Running ||
          job.status === SubagentJobStatus.Cancelling
        ) {
          job.status = SubagentJobStatus.Interrupted;
          job.errorMessage = "Subagent execution ended without a terminal result.";
        }
        job.finishedAt = new Date().toISOString();
        this.finish(job);
      }),
    );
  }

  private finish(job: SubagentJob): void {
    this.notifyJobsChanged();
    Deferred.doneUnsafe(job.done, Effect.void);
    this.pruneTerminalJobs();
  }

  private notifyJobsChanged(): void {
    try {
      this.onJobsChanged?.(this.list());
    } catch {
      console.warn("[subagent] Failed to notify job observers.");
    }
  }

  private pruneTerminalJobs(): void {
    const terminalJobs = [...this.jobs.values()]
      .filter((job) => !isActiveJobStatus(job.status))
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    const removeCount = Math.max(0, terminalJobs.length - this.config.maxRetainedJobs);
    for (const job of terminalJobs.slice(0, removeCount)) this.jobs.delete(job.id);
  }
}

export function formatJobMetadata(
  job: SubagentJob,
  maxBytes: number = DEFAULT_SUBAGENT_CONFIG.maxResultBytes,
): string {
  const details = job.latestDetails;
  const session = details?.sessionFile ? ` session:${details.sessionFile}` : "";
  const usage = details?.usage ? ` usage:${formatUsageCompact(details.usage)}` : "";
  const rawError = job.errorMessage ?? details?.errorMessage;
  const errorMessage = rawError ? boundedBytes(rawError, maxBytes).text : undefined;
  const error = errorMessage ? ` error:${errorMessage}` : "";
  return `[${job.status}] ${job.id} ${job.name}${session}${usage}${error}`;
}

export function formatJobResult(
  job: SubagentJob,
  maxBytes: number = DEFAULT_SUBAGENT_CONFIG.maxResultBytes,
): string {
  if (job.status === SubagentJobStatus.Completed) return job.resultText ?? "";
  const metadata = formatJobMetadata(job, maxBytes);
  const resultText = job.resultText?.trim();
  if (!resultText) return metadata;
  return boundedBytes(`${metadata}\n${resultText}`, maxBytes).text;
}
