import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AnalyzeWorkerEvent, AnalyzeWorkerRequest } from "../../protocol.js";

let input = "";
for await (const chunk of process.stdin) input += String(chunk);
const request = JSON.parse(input) as AnalyzeWorkerRequest;
const scenario = process.env.PI_TEST_ANALYZE_SCENARIO;
writeFileSync(join(request.cwd, "worker.pid"), String(process.pid));

const started: AnalyzeWorkerEvent = { version: 1, type: "started", runId: request.runId };
const diagnostic: AnalyzeWorkerEvent = {
  version: 1,
  type: "diagnostic",
  runId: request.runId,
  event: {
    version: 1,
    runId: request.runId,
    timestampMs: Date.now(),
    type: "stage-started",
    attributes: { stage: "scope" },
    terminal: false,
  },
};
const result: AnalyzeWorkerEvent = {
  version: 1,
  type: "result",
  runId: request.runId,
  result: {
    version: 1,
    summary: { info: 0, warning: 0, error: 0, failures: 0 },
    findings: [],
    analyzerFailures: [],
    benchmarks: [],
  },
};
const complete: AnalyzeWorkerEvent = { version: 1, type: "complete", runId: request.runId };
let frames: readonly AnalyzeWorkerEvent[];
if (scenario === "invalid") {
  process.on("SIGTERM", () => writeFileSync(join(request.cwd, "terminating"), "ready"));
  frames = [{ ...started, runId: "wrong" }];
} else if (scenario === "queued") {
  // One write makes the suffix available alongside the invalid frame. Without
  // the wrong-ID frame the whole sequence is valid, including the diagnostic.
  frames = [started, { ...diagnostic, runId: "wrong" }, diagnostic, result, complete];
} else {
  frames = [started, diagnostic, result, complete];
}
process.stdout.write(frames.map((frame) => JSON.stringify(frame) + "\n").join(""));
if (scenario === "live" || scenario === "invalid") setInterval(() => {}, 1_000);
