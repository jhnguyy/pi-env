import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { SpanExporter } from "@opentelemetry/sdk-trace-node";
import { Effect, Exit, Scope } from "effect";
import {
  AnalyzeWorkerMessageType,
  AnalyzeProtocolPhase,
  acceptProtocolLine,
  initialProtocolState,
  type AnalyzeProtocolState,
  type AnalyzeWorkerEvent,
} from "./protocol.js";
import { ANALYZE_LIMITS, type SafeAnalyzeRequest } from "./policy.js";
import type { AnalysisResult } from "./model.js";
import {
  AnalyzeDiagnosticEventType,
  AnalyzeOutcome,
  AnalyzeSpanName,
  AnalyzeTerminationReason,
  analysisRunAttributes,
  createAnalysisDiagnosticEvent,
  createEffectAnalysisDiagnostics,
} from "./diagnostics.js";
import { AnalysisJournal, journalSink } from "./journal.js";
import { analyzeOtelLayer, resolveAnalyzeOtelConfig } from "./otel.js";
import { scopedChildProcess } from "../process/platform.js";

const MAX_REQUEST_BYTES = 64 * 1024;

export class AnalyzeSupervisorError extends Error {
  constructor(
    readonly kind: "timeout" | "cancelled" | "protocol" | "process" | "configuration",
    message: string,
  ) {
    super(message);
    this.name = "AnalyzeSupervisorError";
  }
}

export interface SupervisorOptions {
  readonly workerPath?: string;
  readonly signal?: AbortSignal;
  readonly onEvent?: (event: AnalyzeWorkerEvent) => void;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly journalDirectory?: string;
  readonly journal?: AnalysisJournal;
  readonly otelExporter?: SpanExporter;
}

function analyzeWorkerPath(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  if (env.PI_ENV_ANALYZE_WORKER !== undefined) return env.PI_ENV_ANALYZE_WORKER;
  const adjacentWorker = new URL("./worker.js", import.meta.url).pathname;
  return existsSync(adjacentWorker)
    ? adjacentWorker
    : new URL("../../extensions/analyze/dist/worker.js", import.meta.url).pathname;
}

function journalEnabled(value: string | undefined): boolean {
  if (value === undefined || value.trim() === "") return true;
  return !["0", "false", "no", "off"].includes(value.trim().toLowerCase());
}

function defaultJournalDirectory(env: Readonly<Record<string, string | undefined>>): string {
  const stateHome = env.XDG_STATE_HOME?.trim();
  return join(
    stateHome && stateHome.length > 0 ? stateHome : join(homedir(), ".local", "state"),
    "pi-env",
    "analyze",
  );
}

function terminationReason(error: AnalyzeSupervisorError): AnalyzeTerminationReason {
  switch (error.kind) {
    case "timeout":
      return AnalyzeTerminationReason.Timeout;
    case "cancelled":
      return AnalyzeTerminationReason.Cancelled;
    case "protocol":
      return AnalyzeTerminationReason.Protocol;
    case "configuration":
      return AnalyzeTerminationReason.Configuration;
    case "process":
      return AnalyzeTerminationReason.Unknown;
  }
}

async function waitForClose(child: ChildProcess): Promise<void> {
  await new Promise<void>((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) {
      resolve();
      return;
    }
    child.once("close", () => resolve());
  });
}

interface AnalyzeRunControl {
  interruption?: AnalyzeSupervisorError;
  terminateProcess?: () => Promise<void>;
}

export async function superviseAnalyze(
  request: SafeAnalyzeRequest,
  options: SupervisorOptions = {},
): Promise<AnalysisResult> {
  const control: AnalyzeRunControl = {};
  let rejectInterrupted!: (error: AnalyzeSupervisorError) => void;
  const interrupted = new Promise<never>((_resolve, reject) => {
    rejectInterrupted = reject;
  });
  const interrupt = (kind: "timeout" | "cancelled", message: string): void => {
    if (control.interruption !== undefined) return;
    control.interruption = new AnalyzeSupervisorError(kind, message);
    rejectInterrupted(control.interruption);
  };
  const abort = (): void => interrupt("cancelled", "analyze request was cancelled");
  const timeout = setTimeout(
    () => interrupt("timeout", "analyze request timed out"),
    request.timeoutMs,
  );
  options.signal?.addEventListener("abort", abort, { once: true });
  if (options.signal?.aborted) abort();

  // Diagnostic IO cannot be cancelled. Let its owner finish and close the journal in order,
  // but wait only for process termination before returning the interruption to the caller.
  try {
    return await Promise.race([runAnalyze(request, options, control), interrupted]);
  } finally {
    clearTimeout(timeout);
    options.signal?.removeEventListener("abort", abort);
    if (control.interruption !== undefined) await control.terminateProcess?.();
  }
}

async function runAnalyze(
  request: SafeAnalyzeRequest,
  options: SupervisorOptions,
  control: AnalyzeRunControl,
): Promise<AnalysisResult> {
  const env: Readonly<Record<string, string | undefined>> = {
    ...process.env,
    ...options.env,
  };
  const configured = await Effect.runPromise(Effect.result(resolveAnalyzeOtelConfig(env)));
  if (configured._tag === "Failure") {
    throw new AnalyzeSupervisorError("configuration", configured.failure.message);
  }

  const configuredJournalDirectory = env.PI_ENV_ANALYZE_JOURNAL_DIR?.trim();
  const ownedJournal =
    options.journal === undefined && journalEnabled(env.PI_ENV_ANALYZE_JOURNAL_ENABLED)
      ? await AnalysisJournal.open({
          directory:
            options.journalDirectory ??
            (configuredJournalDirectory && configuredJournalDirectory.length > 0
              ? configuredJournalDirectory
              : defaultJournalDirectory(env)),
        })
      : undefined;
  const journal = options.journal ?? ownedJournal;
  const diagnostics = createEffectAnalysisDiagnostics({
    telemetryEnabled: configured.success.enabled,
    sink: journal === undefined ? undefined : journalSink(journal),
  });
  const runId = randomUUID();
  const runStarted = Date.now();
  let terminalRecorded = false;

  const record = (
    type: AnalyzeDiagnosticEventType,
    attributes: Readonly<Record<string, unknown>> = {},
  ): Promise<void> =>
    Effect.runPromise(
      diagnostics.record(createAnalysisDiagnosticEvent(runId, Date.now(), type, attributes)),
    );

  const finish = async (
    type:
      | typeof AnalyzeDiagnosticEventType.RunCompleted
      | typeof AnalyzeDiagnosticEventType.RunTerminated,
    outcome: AnalyzeOutcome,
    reason: AnalyzeTerminationReason,
    attributes: Readonly<Record<string, unknown>> = {},
  ): Promise<void> => {
    if (terminalRecorded) return;
    terminalRecorded = true;
    await record(type, {
      outcome,
      termination_reason: reason,
      duration_ms: Date.now() - runStarted,
      ...attributes,
    });
  };

  const rejectIfInterrupted = async (): Promise<void> => {
    const error = control.interruption;
    if (error === undefined) return;
    await finish(
      AnalyzeDiagnosticEventType.RunTerminated,
      error.kind === "cancelled" ? AnalyzeOutcome.Interrupted : AnalyzeOutcome.Failure,
      terminationReason(error),
    );
    throw error;
  };

  const sendRequest = async (
    child: ChildProcess,
    stop: (kind: AnalyzeSupervisorError["kind"], message: string) => Promise<void>,
  ): Promise<void> => {
    const requestLine = `${JSON.stringify({
      version: 1,
      type: AnalyzeWorkerMessageType.Request,
      runId,
      ...request,
    })}\n`;
    if (Buffer.byteLength(requestLine, "utf8") > MAX_REQUEST_BYTES) {
      await stop("configuration", "analyze worker request exceeded its byte limit");
    } else {
      child.stdin?.end(requestLine);
    }
  };

  const settle = async (
    protocolState: AnalyzeProtocolState,
    failure: AnalyzeSupervisorError | undefined,
    trailingOutput: boolean,
  ): Promise<AnalysisResult> => {
    if (failure !== undefined) {
      await finish(
        AnalyzeDiagnosticEventType.RunTerminated,
        failure.kind === "cancelled" ? AnalyzeOutcome.Interrupted : AnalyzeOutcome.Failure,
        terminationReason(failure),
      );
      throw failure;
    }
    if (protocolState.phase !== AnalyzeProtocolPhase.Complete || trailingOutput) {
      const error = new AnalyzeSupervisorError(
        "process",
        "analyze worker exited without a complete bounded result",
      );
      await finish(
        AnalyzeDiagnosticEventType.RunTerminated,
        AnalyzeOutcome.Failure,
        AnalyzeTerminationReason.Unknown,
      );
      throw error;
    }

    const result = protocolState.result;
    await finish(
      AnalyzeDiagnosticEventType.RunCompleted,
      result.summary.failures === 0 ? AnalyzeOutcome.Success : AnalyzeOutcome.Failure,
      AnalyzeTerminationReason.Completed,
      {
        finding_count: result.findings.length,
        failure_count: result.summary.failures,
      },
    );
    return result;
  };

  const lifecycle = async (): Promise<AnalysisResult> => {
    await record(AnalyzeDiagnosticEventType.RunStarted, analysisRunAttributes(request));
    await rejectIfInterrupted();

    const node = env.PI_ENV_NODE_BIN ?? process.execPath;
    const processScope = await Effect.runPromise(Scope.make());
    let acquisition: Promise<ChildProcess> | undefined;
    let processScopeClosed: Promise<void> | undefined;
    const closeProcessScope = (): Promise<void> => {
      processScopeClosed ??= (async () => {
        await acquisition?.catch(() => undefined);
        await Effect.runPromise(Scope.close(processScope, Exit.void));
      })();
      return processScopeClosed;
    };
    control.terminateProcess = closeProcessScope;
    if (control.interruption !== undefined) {
      await closeProcessScope();
      await rejectIfInterrupted();
    }
    let child: ChildProcess;
    try {
      acquisition = Effect.runPromise(
        Scope.provide(
          scopedChildProcess(
            node,
            [
              `--max-old-space-size=${ANALYZE_LIMITS.maxMemoryMb}`,
              options.workerPath ?? analyzeWorkerPath(env),
            ],
            {
              cwd: request.cwd,
              env: { ...process.env, ...env },
              stdio: ["pipe", "pipe", "pipe"],
              killGraceMs: ANALYZE_LIMITS.terminationGraceMs,
            },
          ),
          processScope,
        ),
      );
      child = await acquisition;
    } catch {
      await closeProcessScope().catch(() => undefined);
      await rejectIfInterrupted();
      const error = new AnalyzeSupervisorError("process", "failed to spawn analyze worker");
      await finish(
        AnalyzeDiagnosticEventType.RunTerminated,
        AnalyzeOutcome.Failure,
        AnalyzeTerminationReason.Unknown,
      );
      throw error;
    }

    let pendingStdout = "";
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let failure: AnalyzeSupervisorError | undefined;
    let stopping: Promise<void> | undefined;
    let protocolQueue: Promise<AnalyzeProtocolState> = Promise.resolve(initialProtocolState(runId));

    const stop = (kind: AnalyzeSupervisorError["kind"], message: string): Promise<void> => {
      if (stopping !== undefined) return stopping;
      failure = new AnalyzeSupervisorError(kind, message);
      child.stdin?.destroy();
      stopping = closeProcessScope().catch(() => undefined);
      return stopping;
    };

    child.once("error", () => {
      void stop("process", "analyze worker failed to spawn");
    });
    child.stdin?.on("error", () => {
      // Termination can close stdin while the bounded request is being written.
    });
    child.stdout?.on("data", (chunk: Buffer) => {
      stdoutBytes += chunk.byteLength;
      if (stdoutBytes > ANALYZE_LIMITS.stdoutBytes) {
        void stop("protocol", "analyze worker stdout exceeded its byte limit");
        return;
      }
      pendingStdout += chunk.toString("utf8");
      while (true) {
        const newline = pendingStdout.indexOf("\n");
        if (newline < 0) break;
        const line = pendingStdout.slice(0, newline);
        pendingStdout = pendingStdout.slice(newline + 1);
        protocolQueue = protocolQueue.then(async (protocolState) => {
          if (control.interruption !== undefined) return protocolState;
          let nextState = protocolState;
          try {
            const transition = await Effect.runPromise(acceptProtocolLine(protocolState, line));
            nextState = transition.state;
            if (control.interruption !== undefined) return nextState;
            if (transition.event.type === AnalyzeWorkerMessageType.Diagnostic) {
              await record(transition.event.event.type, transition.event.event.attributes);
            }
            if (control.interruption === undefined) options.onEvent?.(transition.event);
          } catch {
            await stop("protocol", "analyze worker emitted invalid protocol");
          }
          return nextState;
        });
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      stderrBytes += chunk.byteLength;
      if (stderrBytes > ANALYZE_LIMITS.stderrBytes) {
        void stop("protocol", "analyze worker stderr exceeded its byte limit");
      }
    });

    if (control.interruption === undefined) await sendRequest(child, stop);

    await waitForClose(child);
    await closeProcessScope().catch(() => undefined);
    const protocolState = await protocolQueue;
    if (stopping !== undefined) await stopping;
    return settle(protocolState, control.interruption ?? failure, pendingStdout.length > 0);
  };

  try {
    return await Effect.runPromise(
      diagnostics
        .span(AnalyzeSpanName.Run, analysisRunAttributes(request), Effect.promise(lifecycle))
        .pipe(Effect.provide(analyzeOtelLayer(configured.success, options.otelExporter))),
    );
  } finally {
    if (ownedJournal !== undefined) await ownedJournal.close();
  }
}
