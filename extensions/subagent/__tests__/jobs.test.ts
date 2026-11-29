import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { expect, it, vi } from "vitest";
import { DEFAULT_SUBAGENT_CONFIG } from "../config";
import { SubagentRunSupervisor } from "../control";
import { SubagentJobManager, SubagentJobStatus } from "../jobs";

it.each(["append", "notify"] as const)(
  "settles wait and shutdown when terminal job %s fails",
  async (failure) => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = new Error("private observation failure");
    const appendEntry = vi.fn((_type: string, data?: unknown) => {
      if (
        failure === "append" &&
        data !== null &&
        typeof data === "object" &&
        "status" in data &&
        data.status === SubagentJobStatus.Failed
      )
        throw error;
    });
    const notify = vi.fn((jobs: readonly { status: string }[]) => {
      if (failure === "notify" && jobs[0]?.status === SubagentJobStatus.Failed) throw error;
    });
    const supervisor = new SubagentRunSupervisor("job-observation-test", DEFAULT_SUBAGENT_CONFIG);
    const manager = new SubagentJobManager(
      { appendEntry },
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
        status: SubagentJobStatus.Failed,
        finishedAt: expect.any(String),
      });
      await manager.shutdown();

      expect(appendEntry).toHaveBeenCalledWith(
        "subagent-job",
        expect.objectContaining({ status: SubagentJobStatus.Failed }),
      );
      expect(notify).toHaveBeenCalledTimes(2);
      expect(warning).toHaveBeenCalledOnce();
      expect(JSON.stringify(warning.mock.calls)).not.toContain(error.message);
    } finally {
      warning.mockRestore();
      await supervisor.shutdown();
    }
  },
);
