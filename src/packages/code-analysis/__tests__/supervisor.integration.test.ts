import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import { describe, expect, it, vi } from "vitest";
import { AnalysisJournal } from "../journal.js";
import { AnalyzerName, ScopeMode } from "../model.js";
import { ANALYZE_LIMITS, type SafeAnalyzeRequest } from "../policy.js";
import { runPublicAnalyze } from "../public.js";
import { superviseAnalyze } from "../supervisor.js";
import {
  AnalyzeDiagnosticEventType,
  AnalyzeSpanName,
  type AnalysisDiagnosticEvent,
} from "../diagnostics.js";
import * as TempDir from "../../test-support/temp-dir";

const fixtureRoot = (): string => TempDir.forTestSync("pi-analyze-supervisor-");
const disabledEnv = { PI_ENV_ANALYZE_JOURNAL_ENABLED: "false" } as const;

type PathsSafeRequest = Extract<SafeAnalyzeRequest, { readonly scope: typeof ScopeMode.Paths }>;

function safeRequest(
  cwd: string,
  overrides: Partial<Omit<PathsSafeRequest, "cwd" | "scope">> = {},
): PathsSafeRequest {
  return {
    cwd,
    scope: ScopeMode.Paths,
    paths: ["src/example.ts"],
    checks: [AnalyzerName.Duplicates],
    maxMemoryMb: ANALYZE_LIMITS.maxMemoryMb,
    maxSourceFiles: ANALYZE_LIMITS.sourceFiles,
    maxSourceFileBytes: ANALYZE_LIMITS.sourceFileBytes,
    maxSourceBytes: ANALYZE_LIMITS.sourceBytes,
    timeoutMs: 5_000,
    ...overrides,
  };
}

function writeWorker(directory: string, body: string): string {
  const path = join(directory, `worker-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(
    path,
    `let input = "";
for await (const chunk of process.stdin) input += String(chunk);
const request = JSON.parse(input);
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
${body}
`,
    { mode: 0o700 },
  );
  return path;
}

const emptyResult = `{
  version: 1,
  summary: { info: 0, warning: 0, error: 0, failures: 0 },
  findings: [],
  analyzerFailures: [],
  benchmarks: []
}`;

function validWorker(directory: string, diagnostic = ""): string {
  return writeWorker(
    directory,
    `emit({ version: 1, type: "started", runId: request.runId });
${diagnostic}
emit({ version: 1, type: "result", runId: request.runId, result: ${emptyResult} });
emit({ version: 1, type: "complete", runId: request.runId });`,
  );
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    return (cause as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function processTreeFixture(
  mode: "abort" | "timeout",
): Promise<{ workerPid: number; grandchildPid: number }> {
  const cwd = fixtureRoot();
  const pidFile = join(cwd, "pids.json");
  const worker = writeWorker(
    cwd,
    `const { spawn } = await import("node:child_process");
const { writeFileSync } = await import("node:fs");
const grandchild = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ workerPid: process.pid, grandchildPid: grandchild.pid }));
emit({ version: 1, type: "started", runId: request.runId });
setInterval(() => {}, 1000);`,
  );
  const controller = new AbortController();
  const promise = superviseAnalyze(
    safeRequest(cwd, { timeoutMs: mode === "timeout" ? 1_000 : 5_000 }),
    { workerPath: worker, signal: controller.signal, env: disabledEnv },
  );
  await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 3_000 });
  const pids = JSON.parse(readFileSync(pidFile, "utf8")) as {
    workerPid: number;
    grandchildPid: number;
  };
  if (mode === "abort") controller.abort();
  await expect(promise).rejects.toThrow(mode === "abort" ? "cancelled" : "timed out");
  await vi.waitFor(
    () => {
      expect(isAlive(pids.workerPid)).toBe(false);
      expect(isAlive(pids.grandchildPid)).toBe(false);
    },
    { timeout: 3_000 },
  );
  return pids;
}

const lifecycleWorker = fileURLToPath(new URL("./fixtures/supervisor-worker.ts", import.meta.url));

const gatedDeadlineMs = 54_321;

function gateDeadline() {
  let fire!: () => void;
  const nativeTimeout = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
    if (delay === gatedDeadlineMs) fire = () => callback();
    return nativeTimeout(callback, delay, ...args);
  });
  return { fire: () => fire(), restore: () => spy.mockRestore() };
}

type JournalStage = "open" | "diagnostic" | "terminal" | "close";

function blockJournal(stage: JournalStage) {
  let release!: () => void;
  const blocked = new Promise<void>((resolve) => {
    release = resolve;
  });
  const state = {
    entered: false,
    closed: false,
    closeCount: 0,
    events: [] as AnalysisDiagnosticEvent[],
  };
  const pause = async () => {
    state.entered = true;
    await blocked;
  };
  const open = AnalysisJournal.open.bind(AnalysisJournal);
  const append = AnalysisJournal.prototype.append;
  const close = AnalysisJournal.prototype.close;
  const openSpy = vi.spyOn(AnalysisJournal, "open").mockImplementation(async (options) => {
    const journal = await open(options);
    if (stage === "open") await pause();
    return journal;
  });
  const appendSpy = vi
    .spyOn(AnalysisJournal.prototype, "append")
    .mockImplementation(async function (this: AnalysisJournal, event) {
      if (
        (stage === "diagnostic" && event.type === AnalyzeDiagnosticEventType.StageStarted) ||
        (stage === "terminal" && event.terminal)
      )
        await pause();
      await append.call(this, event);
      state.events.push(event);
    });
  const closeSpy = vi
    .spyOn(AnalysisJournal.prototype, "close")
    .mockImplementation(async function (this: AnalysisJournal) {
      state.closeCount++;
      if (stage === "close") await pause();
      try {
        await close.call(this);
        // The owner must observe a rejection even after the caller has left.
        if (stage === "close") throw new Error("late close failure");
      } finally {
        state.closed = true;
      }
    });
  return {
    state,
    release: () => release(),
    async dispose() {
      release();
      try {
        await vi.waitFor(() => expect(state.closed).toBe(true));
      } finally {
        openSpy.mockRestore();
        appendSpy.mockRestore();
        closeSpy.mockRestore();
      }
    },
  };
}

describe("analyze supervisor", () => {
  it.each([
    ["open", "abort"],
    ["diagnostic", "abort"],
    ["diagnostic", "timeout"],
    ["terminal", "abort"],
    ["close", "timeout"],
  ] as const)(
    "joins the worker with blocked %s IO on %s and lets ordered IO finish later",
    async (stage, mode) => {
      const cwd = fixtureRoot();
      const pidFile = join(cwd, "worker.pid");
      const controller = new AbortController();
      const deadline = gateDeadline();
      const journal = blockJournal(stage);
      const result = superviseAnalyze(safeRequest(cwd, { timeoutMs: gatedDeadlineMs }), {
        workerPath: lifecycleWorker,
        signal: controller.signal,
        journalDirectory: join(cwd, "journal"),
        env: {
          PI_ENV_ANALYZE_JOURNAL_ENABLED: "true",
          PI_TEST_ANALYZE_SCENARIO: stage === "diagnostic" ? "live" : "completed",
        },
      });
      const rejected = expect(result).rejects.toMatchObject({
        kind: mode === "abort" ? "cancelled" : "timeout",
      });
      try {
        await vi.waitFor(() => expect(journal.state.entered).toBe(true));
        if (stage === "diagnostic")
          expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(true);
        if (mode === "abort") controller.abort();
        else deadline.fire();
        await rejected;
        if (stage === "open") expect(existsSync(pidFile)).toBe(false);
        else expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);

        expect(journal.state.closed).toBe(false);
        expect(journal.state.closeCount).toBe(stage === "close" ? 1 : 0);
        journal.release();
        await vi.waitFor(() => expect(journal.state.closed).toBe(true));
        expect(journal.state.closeCount).toBe(1);
        const types = journal.state.events.map((event) => event.type);
        const completed = stage === "terminal" || stage === "close";
        expect(types).toEqual([
          AnalyzeDiagnosticEventType.RunStarted,
          ...(stage === "open" ? [] : [AnalyzeDiagnosticEventType.StageStarted]),
          completed
            ? AnalyzeDiagnosticEventType.RunCompleted
            : AnalyzeDiagnosticEventType.RunTerminated,
        ]);
      } finally {
        controller.abort();
        try {
          await journal.dispose();
        } finally {
          deadline.restore();
        }
      }
    },
  );

  it("preserves the original failure for caller and journal when the deadline fires during termination", async () => {
    const cwd = fixtureRoot();
    const pidFile = join(cwd, "worker.pid");
    const journalDirectory = join(cwd, "journal");
    const controller = new AbortController();
    const deadline = gateDeadline();
    const journal = blockJournal("terminal");
    const result = superviseAnalyze(safeRequest(cwd, { timeoutMs: gatedDeadlineMs }), {
      workerPath: lifecycleWorker,
      signal: controller.signal,
      journalDirectory,
      env: { PI_ENV_ANALYZE_JOURNAL_ENABLED: "true", PI_TEST_ANALYZE_SCENARIO: "invalid" },
    });
    const rejected = expect(result).rejects.toMatchObject({
      kind: "protocol",
      message: "analyze worker emitted invalid protocol",
    });
    try {
      // SIGTERM acknowledges the first failure while the child is still alive.
      await vi.waitFor(() => expect(existsSync(join(cwd, "terminating"))).toBe(true));
      expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(true);
      deadline.fire();
      await rejected;
      expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
      await vi.waitFor(() => expect(journal.state.entered).toBe(true));
      journal.release();
      await vi.waitFor(() => expect(journal.state.closed).toBe(true));
      const events = readFileSync(join(journalDirectory, "current.ndjson"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as AnalysisDiagnosticEvent);
      expect(events.filter((event) => event.terminal)).toEqual([
        expect.objectContaining({
          type: AnalyzeDiagnosticEventType.RunTerminated,
          attributes: expect.objectContaining({
            outcome: "failure",
            termination_reason: "protocol",
          }),
        }),
      ]);
    } finally {
      controller.abort();
      try {
        await journal.dispose();
      } finally {
        deadline.restore();
      }
    }
  });

  it("reports worker spawn failures through the supervisor boundary", async () => {
    await expect(
      superviseAnalyze(safeRequest(fixtureRoot()), {
        env: { ...disabledEnv, PI_ENV_NODE_BIN: "/definitely/missing/pi-env-node" },
      }),
    ).rejects.toMatchObject({ kind: "process" });
  });

  it("accepts valid bounded worker protocol and ignores NODE_EXECUTABLE", async () => {
    const cwd = fixtureRoot();
    await expect(
      superviseAnalyze(safeRequest(cwd), {
        workerPath: validWorker(cwd),
        env: {
          ...disabledEnv,
          PI_ENV_NODE_BIN: process.execPath,
          NODE_EXECUTABLE: "/not/a/reusable/node",
        },
      }),
    ).resolves.toMatchObject({ summary: { failures: 0 }, findings: [] });
  });

  it.each([
    [
      "result before started",
      `emit({ version: 1, type: "result", runId: request.runId, result: ${emptyResult} });`,
    ],
    [
      "duplicate started",
      `emit({ version: 1, type: "started", runId: request.runId }); emit({ version: 1, type: "started", runId: request.runId });`,
    ],
    [
      "complete before result",
      `emit({ version: 1, type: "started", runId: request.runId }); emit({ version: 1, type: "complete", runId: request.runId });`,
    ],
    [
      "post terminal",
      `emit({ version: 1, type: "started", runId: request.runId }); emit({ version: 1, type: "result", runId: request.runId, result: ${emptyResult} }); emit({ version: 1, type: "complete", runId: request.runId }); emit({ version: 1, type: "complete", runId: request.runId });`,
    ],
  ])("rejects %s protocol", async (_name, body) => {
    const cwd = fixtureRoot();
    await expect(
      superviseAnalyze(safeRequest(cwd), {
        workerPath: writeWorker(cwd, body),
        env: disabledEnv,
      }),
    ).rejects.toThrow("invalid protocol");
  });

  it("delivers the valid prefix but discards the invalid frame and otherwise-valid queued suffix", async () => {
    const cwd = fixtureRoot();
    const onEvent = vi.fn();
    await expect(
      superviseAnalyze(safeRequest(cwd), {
        workerPath: lifecycleWorker,
        env: { ...disabledEnv, PI_TEST_ANALYZE_SCENARIO: "queued" },
        onEvent,
      }),
    ).rejects.toMatchObject({ kind: "protocol" });
    expect(onEvent.mock.calls).toEqual([[expect.objectContaining({ type: "started" })]]);
  });

  it.runIf(process.platform !== "win32")(
    "cleans descendants after a valid worker exits successfully",
    async () => {
      const cwd = fixtureRoot();
      const pidFile = join(cwd, "successful-descendant.pid");
      const worker = writeWorker(
        cwd,
        `const { spawn } = await import("node:child_process");
const { writeFileSync } = await import("node:fs");
const descendant = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
descendant.unref();
writeFileSync(${JSON.stringify(pidFile)}, String(descendant.pid));
emit({ version: 1, type: "started", runId: request.runId });
emit({ version: 1, type: "result", runId: request.runId, result: ${emptyResult} });
emit({ version: 1, type: "complete", runId: request.runId });`,
      );
      await expect(
        superviseAnalyze(safeRequest(cwd), { workerPath: worker, env: disabledEnv }),
      ).resolves.toMatchObject({ summary: { failures: 0 } });
      const descendantPid = Number(readFileSync(pidFile, "utf8"));
      await vi.waitFor(() => expect(isAlive(descendantPid)).toBe(false), { timeout: 3_000 });
    },
  );

  it("reports a cumulative-output-limit failure from a worker", async () => {
    const cwd = fixtureRoot();
    const worker = writeWorker(
      cwd,
      `process.stdout.write("x".repeat(${ANALYZE_LIMITS.stdoutBytes + 1})); setInterval(() => {}, 1000);`,
    );
    await expect(
      superviseAnalyze(safeRequest(cwd), { workerPath: worker, env: disabledEnv }),
    ).rejects.toThrow("stdout exceeded");
  });

  it("kills the complete process group on AbortSignal cancellation", async () => {
    const pids = await processTreeFixture("abort");
    expect(isAlive(pids.workerPid)).toBe(false);
    expect(isAlive(pids.grandchildPid)).toBe(false);
  });

  it.runIf(process.platform !== "win32")(
    "cancels after worker exit while a descendant holds stdout open",
    async () => {
      const cwd = fixtureRoot();
      const controller = new AbortController();
      const run = superviseAnalyze(safeRequest(cwd), {
        workerPath: lifecycleWorker,
        env: { ...disabledEnv, PI_TEST_ANALYZE_SCENARIO: "inherited-output" },
        signal: controller.signal,
      });
      const outcome = run.then(
        () => ({ kind: "completed" }),
        (error: unknown) => error,
      );
      try {
        const workerPath = join(cwd, "worker.pid");
        const descendantPath = join(cwd, "descendant.pid");
        await vi.waitFor(() => expect(existsSync(descendantPath)).toBe(true), { timeout: 3_000 });
        const workerPid = Number(readFileSync(workerPath, "utf8"));
        await vi.waitFor(() => expect(isAlive(workerPid)).toBe(false), { timeout: 3_000 });
        const descendantPid = Number(readFileSync(descendantPath, "utf8"));
        expect(isAlive(descendantPid)).toBe(true);

        controller.abort();
        await vi.waitFor(() => expect(isAlive(descendantPid)).toBe(false), { timeout: 3_000 });
        expect(await outcome).toMatchObject({ kind: "cancelled" });
      } finally {
        controller.abort();
        await outcome;
      }
    },
  );

  it("kills the complete process group on timeout", async () => {
    const pids = await processTreeFixture("timeout");
    expect(isAlive(pids.workerPid)).toBe(false);
    expect(isAlive(pids.grandchildPid)).toBe(false);
  });

  it.each([undefined, "", "true"])(
    "only persists diagnostics when journaling is enabled (%s)",
    async (enabled) => {
      const cwd = fixtureRoot();
      const stateHome = join(cwd, "state");
      await superviseAnalyze(safeRequest(cwd), {
        workerPath: validWorker(cwd),
        env: {
          XDG_STATE_HOME: stateHome,
          PI_ENV_ANALYZE_OTEL_ENABLED: "false",
          PI_ENV_ANALYZE_JOURNAL_DIR: undefined,
          PI_ENV_ANALYZE_JOURNAL_ENABLED: enabled,
        },
      });
      expect(existsSync(join(stateHome, "pi-env", "analyze", "current.ndjson"))).toBe(
        enabled === "true",
      );
      if (enabled !== "true") expect(existsSync(stateHome)).toBe(false);
    },
  );

  it("owns one bounded OTel root and exactly one sanitized terminal journal event", async () => {
    const cwd = fixtureRoot();
    const journalDirectory = join(cwd, "journal");
    const spans: ReadableSpan[] = [];
    const exporter: SpanExporter = {
      export: (items, callback) => {
        spans.push(...items);
        callback({ code: 0 });
      },
      forceFlush: async () => {},
      shutdown: async () => {},
    };
    const diagnostic = `emit({
      version: 1,
      type: "diagnostic",
      runId: request.runId,
      event: {
        version: 1,
        runId: request.runId,
        timestampMs: Date.now(),
        type: "stage-started",
        attributes: { stage: "scope", path: "/secret/file.ts", token: "secret" },
        terminal: false
      }
    });`;
    await superviseAnalyze(safeRequest(cwd), {
      workerPath: validWorker(cwd, diagnostic),
      journalDirectory,
      otelExporter: exporter,
      env: {
        PI_ENV_ANALYZE_JOURNAL_ENABLED: "true",
        PI_ENV_ANALYZE_OTEL_ENABLED: "true",
        PI_ENV_ANALYZE_OTEL_ENDPOINT: "http://collector.invalid:4318",
      },
    });

    expect(spans.filter((span) => span.name === AnalyzeSpanName.Run)).toHaveLength(1);
    const events = readFileSync(join(journalDirectory, "current.ndjson"), "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(events.filter((event) => event.terminal)).toHaveLength(1);
    expect(events.at(-1)?.type).toBe(AnalyzeDiagnosticEventType.RunCompleted);
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("runs the real isolated worker for safe scoped syntax checks", async () => {
    const cwd = process.cwd();
    const result = await superviseAnalyze(
      safeRequest(cwd, {
        paths: ["src/analyze"],
        checks: [AnalyzerName.AsyncRisk, AnalyzerName.Duplicates, AnalyzerName.TestDuplicates],
        timeoutMs: 20_000,
      }),
      { env: disabledEnv },
    );
    expect(result.analyzerFailures).toEqual([]);
  }, 30_000);
});

describe("public analyze boundary", () => {
  it("reports scoped duplicates through the bounded worker", async () => {
    const cwd = fixtureRoot();
    mkdirSync(join(cwd, "src"));
    writeFileSync(
      join(cwd, "src/dupes.ts"),
      `
      export function alpha(input: number) { const values = [1,2,3,4]; let total = 0; for (const value of values) { if (value > input) total += value * 2; else total += value; } return total; }
      export function beta(other: number) { const values = [1,2,3,4]; let total = 0; for (const value of values) { if (value > other) total += value * 2; else total += value; } return total; }
    `,
    );
    const result = await runPublicAnalyze(
      { cwd, scope: ScopeMode.Paths, paths: ["src"], checks: [AnalyzerName.Duplicates] },
      { env: disabledEnv },
    );
    expect(result.analyzerFailures).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      analyzer: AnalyzerName.Duplicates,
      message: "Structurally duplicate function",
    });
  }, 30_000);

  it("reports scoped duplicate test callbacks through the bounded worker", async () => {
    const cwd = fixtureRoot();
    mkdirSync(join(cwd, "src"));
    writeFileSync(
      join(cwd, "src/example.test.ts"),
      `
      it("first", () => { const values = [1,2,3,4]; let total = 0; for (const value of values) { if (value > 2) total += value * 2; else total += value; } expect(total).toBeGreaterThan(0); });
      test("second", () => { const entries = [5,6,7,8]; let sum = 0; for (const entry of entries) { if (entry > 9) sum += entry * 3; else sum += entry; } expect(sum).toBeGreaterThan(10); });
    `,
    );

    const result = await runPublicAnalyze(
      {
        cwd,
        scope: ScopeMode.Paths,
        paths: ["src/example.test.ts"],
        checks: [AnalyzerName.TestDuplicates],
      },
      { env: disabledEnv },
    );

    expect(result.analyzerFailures).toEqual([]);
    expect(result.findings).toHaveLength(1);
    expect(result.findings[0]).toMatchObject({
      analyzer: AnalyzerName.TestDuplicates,
      message: "Structurally duplicate test callback",
    });
  }, 30_000);

  it("refuses strict and malformed work before spawn", async () => {
    const cwd = fixtureRoot();
    const marker = join(cwd, "spawned");
    const worker = writeWorker(
      cwd,
      `const { writeFileSync } = await import("node:fs");
writeFileSync(${JSON.stringify(marker)}, "spawned");
emit({ version: 1, type: "started", runId: request.runId });
emit({ version: 1, type: "result", runId: request.runId, result: ${emptyResult} });
emit({ version: 1, type: "complete", runId: request.runId });`,
    );
    const strict = await runPublicAnalyze(
      { cwd, scope: ScopeMode.All, checks: [AnalyzerName.Duplicates] },
      { workerPath: worker, env: disabledEnv },
    );
    expect(strict.analyzerFailures[0]).toMatchObject({ analyzer: "containment" });
    expect(existsSync(marker)).toBe(false);

    const invalid = await runPublicAnalyze(
      {
        cwd,
        scope: ScopeMode.All,
        paths: ["../outside.ts"],
        checks: [AnalyzerName.Types],
      },
      { workerPath: worker, env: disabledEnv },
    );
    expect(invalid.analyzerFailures[0]).toMatchObject({ analyzer: "configuration" });
    expect(existsSync(marker)).toBe(false);
  });

  it("reports invalid explicit OTLP configuration before spawning", async () => {
    const cwd = fixtureRoot();
    const marker = join(cwd, "otel-spawned");
    const worker = writeWorker(
      cwd,
      `const { writeFileSync } = await import("node:fs"); writeFileSync(${JSON.stringify(marker)}, "spawned");`,
    );
    const result = await runPublicAnalyze(
      {
        cwd,
        scope: ScopeMode.Paths,
        paths: ["src/a.ts"],
        checks: [AnalyzerName.Duplicates],
      },
      {
        workerPath: worker,
        env: {
          PI_ENV_ANALYZE_JOURNAL_ENABLED: "false",
          PI_ENV_ANALYZE_OTEL_ENABLED: "true",
        },
      },
    );
    expect(result.analyzerFailures[0]?.message).toContain("must be an http(s) URL");
    expect(existsSync(marker)).toBe(false);
  });
});
