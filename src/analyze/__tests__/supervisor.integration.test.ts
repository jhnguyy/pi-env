import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import { describe, expect, it, vi } from "vitest";
import { AnalysisJournal } from "../journal.js";
import { AnalyzerName, ScopeMode } from "../model.js";
import { ANALYZE_LIMITS, type SafeAnalyzeRequest } from "../policy.js";
import { runPublicAnalyze } from "../public.js";
import { superviseAnalyze } from "../supervisor.js";
import { AnalyzeDiagnosticEventType, AnalyzeSpanName } from "../diagnostics.js";
import * as TempDir from "../../testing/temp-dir";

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

async function waitFor(predicate: () => boolean, timeoutMs = 3_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error("condition timed out");
    await new Promise((resolve) => setTimeout(resolve, 20));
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
  await waitFor(() => existsSync(pidFile));
  const pids = JSON.parse(readFileSync(pidFile, "utf8")) as {
    workerPid: number;
    grandchildPid: number;
  };
  if (mode === "abort") controller.abort();
  await expect(promise).rejects.toThrow(mode === "abort" ? "cancelled" : "timed out");
  await waitFor(() => !isAlive(pids.workerPid) && !isAlive(pids.grandchildPid));
  return pids;
}

function gate(): { promise: Promise<void>; release: () => void } {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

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

describe("analyze supervisor", () => {
  it.each([
    ["open", "abort"],
    ["start", "timeout"],
    ["diagnostic", "abort"],
    ["live diagnostic", "timeout"],
    ["terminal", "abort"],
    ["close", "timeout"],
  ] as const)("bounds %s IO on %s without cancelling or overlapping it", async (stage, mode) => {
    const cwd = fixtureRoot();
    const pidFile = join(cwd, "worker.pid");
    const entered = gate();
    const blocked = gate();
    const closed = gate();
    const controller = new AbortController();
    const events: string[] = [];
    let closeCount = 0;
    const deadline = gateDeadline();
    const pause = async (): Promise<void> => {
      entered.release();
      await blocked.promise;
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
          (stage === "start" && event.type === AnalyzeDiagnosticEventType.RunStarted) ||
          ((stage === "diagnostic" || stage === "live diagnostic") &&
            event.type === AnalyzeDiagnosticEventType.StageStarted) ||
          (stage === "terminal" && event.terminal)
        )
          await pause();
        await append.call(this, event);
        events.push(event.type);
      });
    const closeSpy = vi
      .spyOn(AnalysisJournal.prototype, "close")
      .mockImplementation(async function (this: AnalysisJournal) {
        closeCount++;
        if (stage === "close") await pause();
        await close.call(this);
        closed.release();
        // A late failure from detached IO must remain observed by its owner.
        if (stage === "close") throw new Error("late close failure");
      });
    const worker = writeWorker(
      cwd,
      `
const { writeFileSync } = await import("node:fs");
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
emit({ version: 1, type: "started", runId: request.runId });
emit({ version: 1, type: "diagnostic", runId: request.runId, event: {
  version: 1, runId: request.runId, timestampMs: Date.now(), type: "stage-started",
  attributes: { stage: "scope" }, terminal: false
} });
emit({ version: 1, type: "result", runId: request.runId, result: ${emptyResult} });
emit({ version: 1, type: "complete", runId: request.runId });
${stage === "live diagnostic" ? "setInterval(() => {}, 1000);" : ""}`,
    );
    const result = superviseAnalyze(safeRequest(cwd, { timeoutMs: gatedDeadlineMs }), {
      workerPath: worker,
      signal: controller.signal,
      journalDirectory: join(cwd, "journal"),
      env: { PI_ENV_ANALYZE_JOURNAL_ENABLED: "true" },
    });
    const rejected = expect(result).rejects.toMatchObject({
      kind: mode === "abort" ? "cancelled" : "timeout",
    });
    try {
      await entered.promise;
      if (stage === "diagnostic") {
        await waitFor(() => !isAlive(Number(readFileSync(pidFile, "utf8"))));
      }
      if (stage === "live diagnostic")
        expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(true);
      // The deadline is fired only once IO is demonstrably blocked; no sleep races.
      if (mode === "abort") controller.abort();
      else deadline.fire();
      await rejected;
      if (existsSync(pidFile)) expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
      expect(closeCount).toBe(stage === "close" ? 1 : 0);
      blocked.release();
      await closed.promise;
      expect(closeCount).toBe(1);
      expect(events[0]).toBe(AnalyzeDiagnosticEventType.RunStarted);
      if (stage === "diagnostic" || stage === "live diagnostic") {
        expect(events).toEqual([
          AnalyzeDiagnosticEventType.RunStarted,
          AnalyzeDiagnosticEventType.StageStarted,
          AnalyzeDiagnosticEventType.RunTerminated,
        ]);
      }
      expect(
        events.filter(
          (type) =>
            type === AnalyzeDiagnosticEventType.RunTerminated ||
            type === AnalyzeDiagnosticEventType.RunCompleted,
        ),
      ).toHaveLength(1);
      expect(events.at(-1)).toBe(
        stage === "terminal" || stage === "close"
          ? AnalyzeDiagnosticEventType.RunCompleted
          : AnalyzeDiagnosticEventType.RunTerminated,
      );
      if (stage === "open" || stage === "start") expect(existsSync(pidFile)).toBe(false);
    } finally {
      blocked.release();
      await closed.promise;
      deadline.restore();
      openSpy.mockRestore();
      appendSpy.mockRestore();
      closeSpy.mockRestore();
    }
  });
  it.each([
    ["teardown", "timeout"],
    ["terminal IO", "abort"],
  ] as const)("preserves worker failure during %s on %s", async (stage, mode) => {
    const cwd = fixtureRoot();
    const pidFile = join(cwd, "worker.pid");
    const terminatingFile = join(cwd, "terminating");
    const journalDirectory = join(cwd, "journal");
    const terminal = gate();
    const blocked = gate();
    const closed = gate();
    const controller = new AbortController();
    const deadline = gateDeadline();
    const append = AnalysisJournal.prototype.append;
    const close = AnalysisJournal.prototype.close;
    const appendSpy = vi
      .spyOn(AnalysisJournal.prototype, "append")
      .mockImplementation(async function (this: AnalysisJournal, event) {
        if (event.terminal) {
          terminal.release();
          await blocked.promise;
        }
        await append.call(this, event);
      });
    const closeSpy = vi
      .spyOn(AnalysisJournal.prototype, "close")
      .mockImplementation(async function (this: AnalysisJournal) {
        await close.call(this);
        closed.release();
      });
    const worker = writeWorker(
      cwd,
      `const { writeFileSync } = await import("node:fs");
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
process.on("SIGTERM", () => writeFileSync(${JSON.stringify(terminatingFile)}, "ready"));
emit({ version: 1, type: "started", runId: "wrong" });
setInterval(() => {}, 1000);`,
    );
    const result = superviseAnalyze(safeRequest(cwd, { timeoutMs: gatedDeadlineMs }), {
      workerPath: worker,
      signal: controller.signal,
      journalDirectory,
      env: { PI_ENV_ANALYZE_JOURNAL_ENABLED: "true" },
    });
    const rejected = expect(result).rejects.toMatchObject({
      kind: "protocol",
      message: "analyze worker emitted invalid protocol",
    });
    try {
      // SIGTERM proves the invalid protocol was detected before interruption.
      await waitFor(() => existsSync(terminatingFile));
      if (stage === "terminal IO") await terminal.promise;
      else expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(true);
      if (mode === "abort") controller.abort();
      else deadline.fire();
      await rejected;
      expect(isAlive(Number(readFileSync(pidFile, "utf8")))).toBe(false);
      // The caller leaves blocked diagnostic IO only after joining termination.
      await terminal.promise;
      blocked.release();
      await closed.promise;
      const events = readFileSync(join(journalDirectory, "current.ndjson"), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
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
      blocked.release();
      await closed.promise;
      deadline.restore();
      appendSpy.mockRestore();
      closeSpy.mockRestore();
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

  it("rejects a wrong run ID without delivering later queued frames", async () => {
    const cwd = fixtureRoot();
    const onEvent = vi.fn();
    const worker = writeWorker(
      cwd,
      `process.stdout.write(["wrong", request.runId].map((runId) =>
  JSON.stringify({ version: 1, type: "started", runId }) + "\\n").join(""));`,
    );
    await expect(
      superviseAnalyze(safeRequest(cwd), { workerPath: worker, env: disabledEnv, onEvent }),
    ).rejects.toMatchObject({ kind: "protocol" });
    expect(onEvent).not.toHaveBeenCalled();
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
      await waitFor(() => !isAlive(descendantPid));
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

  it("kills the complete process group on timeout", async () => {
    const pids = await processTreeFixture("timeout");
    expect(isAlive(pids.workerPid)).toBe(false);
    expect(isAlive(pids.grandchildPid)).toBe(false);
  });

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
