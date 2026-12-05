---
name: orchestration
description: Use subagents for independent work, parallel exploration, dependency graphs, review loops, and repeatable workflows.
---

# Orchestration

Brief a child as you would a capable peer taking over part of the work. Pass along the outcome, constraints, and context it cannot easily recover. A reference to the relevant artifact and the question you want answered are often enough. Leave the investigation and implementation to the child unless the approach itself matters. The parent remains responsible for what it integrates or reports as verified.

## Ways to use subagents

A child can take a side investigation or run a check while the parent keeps moving. Several children can work in parallel on separate components, or look at the same problem from different angles. Distinct scopes avoid collisions when the outputs will be combined. Separate contexts help when the aim is to compare explanations or have reviewers form independent judgments before seeing one another's conclusions.

A dependency graph lets you mix parallel and sequential work without making every child wait for the whole group. For example, one child can trace the current interface while another checks what callers rely on. An implementation can use both findings, then a verifier can check the resulting change. If only one finding blocks a track, start that track when its input is ready. Pass on the artifact or finding the next child needs, not the transcript that produced it.

A review loop is useful when the parts are too coupled to split into separate edits. Let one child produce a candidate and another challenge it against the original requirements. Bring the objection back into the next revision, then check whether the revision resolves it. In exploratory work, pass along why a plausible approach failed as well as what worked; otherwise the next child may repeat the same attempt.

A repeatable workflow makes sense when the inputs and steps are already known. For example, review each changed package in parallel, collect the findings by package, then verify the combined result after fixes. The sequence can stay in the parent session; it does not need a script. Keep references to the results you plan to reuse. If a step fails, check its partial effects before retrying it with the same inputs.

These shapes can change as the work develops. Evidence from a first pass can reveal a better split or show that two tracks should converge on one candidate. When a finding invalidates an assumption, revise the work that depends on it and leave unrelated work moving. If a run spans sessions, retain the current decision, verified artifacts, and what can start next so a fresh session can pick it up.

Check the live `subagent` tool description when the pattern depends on concurrency, workspace isolation, or follow-up. Separate contexts do not isolate files or shared services, and jobs launched together may still serialize. Use separate workspaces when edits or builds would interfere. Verify the combined result when it matters: separate passes do not show that the parts work together.

## When full evaluation is the bottleneck

A full benchmark may take longer than exploring several candidate edits. Agree on the metric, baseline, correctness constraints, and budget, then let children find targets and fast local checks together. A cheap check is useful if it ranks edits well enough to guide search, not because its score matches the full benchmark.

Use the parent or a separate evaluator to confirm promising candidates against the unchanged acceptance checks on a clean baseline. Compare how the fast and full checks rank the same candidates, ignoring differences within measurement noise. If the fast check cannot reliably rank changes, replace it or fall back to the full evaluation. Share confirmed changes when another child can build on them, and retest the combination before reporting a gain.
