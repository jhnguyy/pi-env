import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { noopToolingTelemetryRuntime } from "../../../packages/telemetry/tooling";
import { DEFAULT_SUBAGENT_CONFIG } from "../config";
import { SubagentRunSupervisor } from "../control";
import { SubagentJobManager, SubagentJobStatus } from "../jobs";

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
