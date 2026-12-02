import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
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
    undefined,
    DEFAULT_SUBAGENT_CONFIG,
    supervisor,
    notify,
  );
  try {
    // An invalid explicit cwd terminates before creating a native child.
    const job = manager.start({ task: "fixture", cwd: "relative-path" }, {
      cwd: process.cwd(),
    } as ExtensionContext);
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
    await supervisor.shutdown();
  }
});
