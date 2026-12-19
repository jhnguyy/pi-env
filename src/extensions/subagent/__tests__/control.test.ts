import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DEFAULT_SUBAGENT_CONFIG,
  MAX_SUBAGENT_RUN_MS,
  type SubagentRuntimeConfig,
} from "../config";
import * as Control from "../control";
import * as ChildTypes from "../child-types";
import { testCleanup } from "./cleanup";

function config(overrides: Partial<SubagentRuntimeConfig> = {}): SubagentRuntimeConfig {
  return { ...DEFAULT_SUBAGENT_CONFIG, maxConcurrentRuns: 2, maxPendingRuns: 2, ...overrides };
}
function fixture(
  id: string,
  overrides: Partial<SubagentRuntimeConfig> = {},
  cleanup = testCleanup(),
) {
  const supervisor = new Control.SubagentRunSupervisor(id, config(overrides));
  const leases = new Set<Awaited<ReturnType<typeof supervisor.acquire>>>();
  let closing = false;
  cleanup(
    () => {
      closing = true;
      for (const lease of leases) lease.release();
    },
    () => supervisor.shutdown(),
  );
  return {
    supervisor,
    cleanup,
    acquire: (input: Parameters<typeof supervisor.acquire>[0]) => {
      const pending = supervisor.acquire(input).then((lease) => {
        if (closing) lease.release();
        else leases.add(lease);
        return lease;
      });
      // Teardown may reject a queued acquisition after its scenario already failed.
      void pending.catch(() => {});
      return pending;
    },
  };
}

describe("shared subagent run supervisor", () => {
  it.each([true, false])(
    "reports rejected eviction cleanup at shutdown even when closed=%s",
    async (closedAfterFailure) => {
      // Inject failure at the existing owner close port: SDK hooks do not reliably reject dispose.
      const supervisor = new Control.SubagentRunSupervisor(
        "eviction-failure",
        config({ maxRetainedJobs: 1 }),
      );
      const failure = new Error("native disposal failed");
      const verifyShutdown = () =>
        expect(supervisor.shutdown()).rejects.toMatchObject({
          errors: expect.arrayContaining([expect.objectContaining({ cause: failure })]),
        });
      testCleanup()(verifyShutdown);
      let closed = false;
      const child = (id: string, broken: boolean) => ({
        id,
        runId: id,
        summary: () => ({
          id,
          runId: id,
          name: id,
          task: "task",
          cwd: "/fixture",
          sessionFile: undefined,
          model: undefined,
          state:
            broken && closed
              ? ChildTypes.NativeChildState.Closed
              : ChildTypes.NativeChildState.Idle,
        }),
        checkpointUsage: () => {},
        inspect: () => {
          throw new Error("unused inspection");
        },
        input: async () => {
          throw new Error("unused input");
        },
        cancel: async () => {},
        close: async () => {
          if (broken) {
            closed = closedAfterFailure;
            throw failure;
          }
        },
      });
      supervisor.retainChild(child("broken", true));
      supervisor.retainChild(child("retained", false));
      supervisor.pruneChildren();
      await Promise.resolve();
      await Promise.resolve();
      await verifyShutdown();
    },
  );

  it("coalesces parent disposal until held work settles without reopening admission", async () => {
    const cleanup = testCleanup();
    const supervisor = Control.getOrCreateSubagentRunSupervisor("coalesced-dispose", config());
    cleanup(() => Control.disposeSubagentRunSupervisor("coalesced-dispose"));
    const lease = await supervisor.acquire({ cwd: "/coalesced" });
    cleanup(() => lease.release());
    let secondFinished = false;
    const first = Control.disposeSubagentRunSupervisor("coalesced-dispose");
    const second = Control.disposeSubagentRunSupervisor("coalesced-dispose").then(() => {
      secondFinished = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(secondFinished).toBe(false);
    expect(Control.getOrCreateSubagentRunSupervisor("coalesced-dispose", config())).toBe(
      supervisor,
    );
    await expect(supervisor.acquire({ cwd: "/late" })).rejects.toMatchObject({ reason: "closed" });
    lease.release();
    await Promise.all([first, second]);
    expect(Control.getSubagentRunSupervisor("coalesced-dispose")).toBeUndefined();
  });

  it("removes pending admission before the active lease releases", async () => {
    const { supervisor, cleanup, acquire } = fixture("abort", {
      maxConcurrentRuns: 1,
      maxPendingRuns: 1,
    });
    const active = await acquire({ cwd: "/active" });
    const controller = new AbortController();
    cleanup(() => controller.abort());
    const pending = acquire({ cwd: "/pending", signal: controller.signal });
    await expect(supervisor.acquire({ cwd: "/full" })).rejects.toMatchObject({
      reason: "capacity",
    });
    controller.abort();
    await expect(pending).rejects.toMatchObject({ reason: "aborted" });
    const replacement = acquire({ cwd: "/replacement" });
    await expect(supervisor.acquire({ cwd: "/still-full" })).rejects.toMatchObject({
      reason: "capacity",
    });
    active.release();
    (await replacement).release();
  });

  it("serializes runs in one workspace without blocking independent workspaces", async () => {
    const root = mkdtempSync(join(tmpdir(), "pi-subagent-supervisor-workspace-"));
    const cleanup = testCleanup();
    cleanup(() => rmSync(root, { recursive: true, force: true }));
    const workspace = join(root, "repo");
    const child = join(workspace, "packages", "child");
    const independent = join(root, "other");
    mkdirSync(join(workspace, ".git"), { recursive: true });
    mkdirSync(child, { recursive: true });
    mkdirSync(join(independent, ".git"), { recursive: true });
    const { acquire } = fixture("workspace", {}, cleanup);
    const first = await acquire({ cwd: workspace });
    let sameWorkspaceStarted = false;
    const queued = acquire({ cwd: child }).then((lease) => {
      sameWorkspaceStarted = true;
      return lease;
    });
    const other = await acquire({ cwd: independent });
    expect(sameWorkspaceStarted).toBe(false);
    first.release();
    (await queued).release();
    other.release();
  });

  it("aborts a run at its wall-time limit", async () => {
    const { acquire } = fixture("deadline", { maxRunMs: 20 });
    const lease = await acquire({ cwd: "/timed" });
    expect(lease.signal.aborted).toBe(false);
    await new Promise<void>((resolve) =>
      lease.signal.addEventListener("abort", () => resolve(), { once: true }),
    );
    expect(lease.signal.aborted).toBe(true);
  });

  it("clamps oversized maxRunMs to safe Node timer bounds instead of overflowing", async () => {
    const timeoutSpy = vi.spyOn(globalThis, "setTimeout");
    try {
      const { acquire } = fixture("clamped-deadline", { maxRunMs: MAX_SUBAGENT_RUN_MS + 5_000 });
      const lease = await acquire({ cwd: "/clamped" });
      expect(timeoutSpy).toHaveBeenCalledWith(expect.any(Function), MAX_SUBAGENT_RUN_MS);
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(lease.signal.aborted).toBe(false);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("clears a disposed supervisor from the registry even when shutdown rejects", async () => {
    const sessionId = "dispose-rejects-cleanup";
    const supervisor = Control.getOrCreateSubagentRunSupervisor(sessionId, config());
    const failure = new Error("close failed");
    supervisor.retainChild({
      id: "broken-child",
      runId: "broken-child",
      summary: () => ({
        id: "broken-child",
        runId: "broken-child",
        name: "broken-child",
        task: "task",
        cwd: "/fixture",
        sessionFile: undefined,
        model: undefined,
        state: ChildTypes.NativeChildState.Idle,
      }),
      checkpointUsage: () => {},
      inspect: () => {
        throw new Error("unused inspection");
      },
      input: async () => {
        throw new Error("unused input");
      },
      cancel: async () => {},
      close: async () => {
        throw failure;
      },
    });

    await expect(Control.disposeSubagentRunSupervisor(sessionId)).rejects.toMatchObject({
      errors: [failure],
    });
    expect(Control.getSubagentRunSupervisor(sessionId)).toBeUndefined();
  });
});
