import { describe, expect, it, vi } from "vitest";
import {
  AnalyzerName,
  ScopeMode,
  type AnalysisResult,
} from "../../../packages/code-analysis/model";
import { createAnalyzeTool } from "../index";
import * as TempDir from "../../../packages/test-support/temp-dir";

const result: AnalysisResult = {
  version: 1,
  summary: { info: 0, warning: 2, error: 0, failures: 0 },
  findings: [
    {
      id: "1",
      analyzer: "duplicates",
      kind: "duplicate",
      severity: "warning",
      message: "first",
      location: { path: "a.ts", line: 1, column: 1 },
    },
    {
      id: "2",
      analyzer: "duplicates",
      kind: "duplicate",
      severity: "warning",
      message: "second",
      location: { path: "b.ts", line: 2, column: 1 },
    },
  ],
  analyzerFailures: [],
  benchmarks: [],
};

const execute = async (
  params: Parameters<ReturnType<typeof createAnalyzeTool>["execute"]>[1],
  runner = vi.fn(async () => result),
  signal = new AbortController().signal,
) => {
  const tool = createAnalyzeTool(runner);
  const output = await tool.execute("call", params, signal, undefined, {} as never);
  return { output, runner };
};

describe("analyze tool", () => {
  it("points the engine at the requested worktree and keeps output compact", async () => {
    const worktree = TempDir.forTestSync("analyze-tool-");
    const { output, runner } = await execute({
      worktree,
      scope: ScopeMode.Diff,
      ref: "main",
      checks: [AnalyzerName.Duplicates],
      max_findings: 1,
    });

    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: worktree,
        scope: ScopeMode.Diff,
        ref: "main",
        checks: [AnalyzerName.Duplicates],
      }),
      expect.any(AbortSignal),
    );
    expect(output.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("Summary: 0 errors, 2 warnings"),
    });
    expect(output.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("1 additional findings omitted"),
    });
    expect(output.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("warning\tduplicates\ta.ts:1:1\tfirst"),
    });
    expect(output.content[0]).not.toMatchObject({ text: expect.stringContaining("b.ts:2:1") });
    expect(output.details).toMatchObject({
      summary: result.summary,
      findings: [result.findings[0]],
      omittedFindings: 1,
    });
  });

  it("reports the runner's failure in tool text and details", async () => {
    const worktree = TempDir.forTestSync("analyze-tool-");
    const failure = { analyzer: "duplicates", message: "Source unavailable" } as const;
    const { output } = await execute(
      { worktree },
      vi.fn(async () => ({
        ...result,
        summary: { ...result.summary, failures: 1 },
        analyzerFailures: [failure],
      })),
    );

    expect(output.details?.analyzerFailures).toEqual([failure]);
    expect(output.content[0]).toMatchObject({
      type: "text",
      text: expect.stringContaining("failure\tduplicates\tSource unavailable"),
    });
  });

  it("rejects pre-cancelled execution without invoking the runner", async () => {
    const controller = new AbortController();
    const runner = vi.fn(async () => result);
    controller.abort();
    await expect(execute({ worktree: "/tmp" }, runner, controller.signal)).rejects.toThrow();
    expect(runner).not.toHaveBeenCalled();
  });

  it("requires absolute worktrees", async () => {
    await expect(execute({ worktree: "relative" })).rejects.toThrow("absolute path");
  });
});
