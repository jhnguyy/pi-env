import { Context, Layer } from "effect";
import { streamProcess } from "../process/platform.js";

export { DEFAULT_BENCHMARK_TIMEOUT_MS, DEFAULT_EXTERNAL_TIMEOUT_MS } from "../process/platform.js";
export type { StreamProcessOptions } from "../process/platform.js";

/** The single cross-module seam for bounded, cancellable subprocess execution. */
export class ProcessService extends Context.Service<
  ProcessService,
  {
    readonly run: typeof streamProcess;
  }
>()("pi/analyze/ProcessService") {}

/** Builds the service layer used by engine compatibility seams and tests. */
export const processServiceLayer = (run: typeof streamProcess = streamProcess) =>
  Layer.succeed(ProcessService, { run });

/** Leaves parent/headroom space and never grants an analyzer more than 1 GiB. */
export function childHeapLimitMb(maxMemoryMb: number, parentRssBytes: number): number {
  const remaining = maxMemoryMb - Math.ceil(parentRssBytes / 1024 / 1024) - 512;
  return Math.max(64, Math.min(1024, Math.floor(remaining)));
}

export function nodeAnalyzerEnvironment(
  maxMemoryMb: number,
  env: NodeJS.ProcessEnv = process.env,
  parentRssBytes = process.memoryUsage().rss,
): NodeJS.ProcessEnv {
  const prior = env.NODE_OPTIONS?.trim();
  return {
    ...env,
    NODE_OPTIONS: [prior, `--max-old-space-size=${childHeapLimitMb(maxMemoryMb, parentRssBytes)}`]
      .filter(Boolean)
      .join(" "),
  };
}
