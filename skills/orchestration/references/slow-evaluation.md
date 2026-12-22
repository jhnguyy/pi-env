# When full evaluation is the bottleneck

A full benchmark may take longer than exploring several candidate edits. Agree on the metric, baseline, correctness constraints, and budget, then let children find targets and fast local checks together. A cheap check is useful if it ranks edits well enough to guide search, not because its score matches the full benchmark.

Use the parent or a separate evaluator to confirm promising candidates against the unchanged acceptance checks on a clean baseline. Compare how the fast and full checks rank the same candidates, ignoring differences within measurement noise. If the fast check cannot reliably rank changes, replace it or fall back to the full evaluation. Share confirmed changes when another child can build on them, and retest the combination before reporting a gain.
