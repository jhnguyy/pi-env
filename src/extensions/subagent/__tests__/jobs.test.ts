import { Deferred } from "effect";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { noopToolingTelemetryRuntime } from "../../../packages/telemetry/tooling";
import { DEFAULT_SUBAGENT_CONFIG } from "../config";
import { SubagentRunSupervisor } from "../control";
import {
  formatJobMetadata,
  formatJobResult,
  SubagentJobManager,
  SubagentJobStatus,
  type SubagentJob,
} from "../jobs";
import { zeroUsage } from "../usage";

it("settles wait and shutdown when terminal job notification throws", async () => {
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const error = new Error("private observation failure");
  const terminalNotifications = new Set<string>();
  const notify = vi.fn((jobs: readonly { id: string; status: string }[]) => {
    const terminal = jobs.find((job) => job.status === SubagentJobStatus.Failed);
    if (!terminal) return;
    terminalNotifications.add(terminal.id);
    throw error;
  });
  const supervisor = new SubagentRunSupervisor("job-observation-test", DEFAULT_SUBAGENT_CONFIG);
  const manager = new SubagentJobManager(
    undefined,
    noopToolingTelemetryRuntime,
    DEFAULT_SUBAGENT_CONFIG,
    supervisor,
    notify,
  );
  const cwd = process.cwd();
  const sessionManager = SessionManager.inMemory(cwd);
  const storage = vi.spyOn(sessionManager, "getSessionDir").mockImplementation(() => {
    throw new Error("Session storage unavailable");
  });
  try {
    const job = manager.start(
      { name: "fixture", task: "fixture", cwd },
      { cwd, sessionManager, isProjectTrusted: () => false },
    );
    await expect(manager.wait(job.id, AbortSignal.timeout(1_000))).resolves.toMatchObject({
      id: job.id,
      status: SubagentJobStatus.Failed,
      finishedAt: expect.any(String),
    });
    await expect(manager.shutdown()).resolves.toBeUndefined();

    expect(terminalNotifications.has(job.id)).toBe(true);
    expect(notify.mock.results).toContainEqual({ type: "throw", value: error });
  } finally {
    warning.mockRestore();
    storage.mockRestore();
    await supervisor.shutdown();
  }
});

it("surfaces failure diagnostics in formatted job status and result text", () => {
  const job: SubagentJob = {
    id: "job-failed-1",
    name: "audit",
    task: "inspect",
    cwd: "/tmp/project",
    status: SubagentJobStatus.Failed,
    resultText: "Subagent error: Provider returned 503",
    latestDetails: {
      name: "audit",
      task: "inspect",
      toolNames: [],
      modelOverride: undefined,
      finalOutput: "Subagent error: Provider returned 503",
      toolCallCount: 0,
      usage: zeroUsage(),
      stopReason: "error",
      errorMessage: "Provider returned 503",
      isError: true,
      turnLimitExceeded: false,
    },
    done: Deferred.makeUnsafe<void>(),
    controller: new AbortController(),
    createdAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
  };

  const statusText = formatJobMetadata(job);
  expect(statusText).toContain("[failed] job-failed-1 audit");
  expect(statusText).toContain("error:Provider returned 503");

  const resultText = formatJobResult(job);
  expect(resultText).toContain("error:Provider returned 503");
  expect(resultText).toContain("Subagent error: Provider returned 503");
});

it("bounds oversized failure diagnostics in job status and result text", () => {
  const hugeError = `Provider failed: ${"E".repeat(DEFAULT_SUBAGENT_CONFIG.maxResultBytes + 4_096)}`;
  const hugeResult = `Subagent error: ${"R".repeat(DEFAULT_SUBAGENT_CONFIG.maxResultBytes + 4_096)}`;
  const job: SubagentJob = {
    id: "job-failed-oversized",
    name: "audit",
    task: "inspect",
    cwd: "/tmp/project",
    status: SubagentJobStatus.Failed,
    errorMessage: hugeError,
    resultText: hugeResult,
    done: Deferred.makeUnsafe<void>(),
    controller: new AbortController(),
    createdAt: new Date().toISOString(),
    finishedAt: new Date().toISOString(),
  };

  const statusText = formatJobMetadata(job);
  expect(statusText).toContain("error:Provider failed:");
  expect(statusText).toContain("[Output truncated.");
  expect(Buffer.byteLength(statusText, "utf8")).toBeLessThan(
    DEFAULT_SUBAGENT_CONFIG.maxResultBytes + 256,
  );

  const resultText = formatJobResult(job);
  expect(resultText).toContain("error:Provider failed:");
  expect(resultText).toContain("[Output truncated.");
  expect(Buffer.byteLength(resultText, "utf8")).toBeLessThanOrEqual(
    DEFAULT_SUBAGENT_CONFIG.maxResultBytes,
  );
});
