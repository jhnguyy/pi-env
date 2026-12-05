---
name: orchestration
description: Coordinates subagents that investigate tasks, discover relevant skills and tools, and return work for integration. Use when work benefits from parallel execution, isolated contexts, or dependent stages.
---

# Orchestration

## Prepare bounded work

Delegate when a separate context or execution boundary justifies the coordination cost. Keep scope, sequencing, integration, and completion in the parent session. Before dispatch, inspect the live `subagent` tool description for available agents, models, actions, tools, job lifecycle, and runtime limits.

Set the shared objective, constraints, and evidence needed for acceptance. Give each child a goal, relevant context, and explicit boundaries. When the right decomposition is unclear, ask children to propose targets or approaches from evidence rather than treating the parent's initial breakdown as fixed. Give concurrent writers separate worktrees or non-overlapping write scopes.

Pass relevant skills and references based on your interpretation of the task. Use tool search when available to discover capabilities, and let children find other applicable skills and tools as their investigation develops. Supplied references are starting points, not an exhaustive procedure.

Bound tool access and context to the task's scope and privacy requirements. Supply relevant facts or file references rather than the parent transcript, and gather shared evidence once unless independent investigation is the purpose. Keep children isolated from each other, routing results and new decisions through the parent. For independent reviews, provide the same evidence with distinct review scopes.

## Schedule and integrate

Start independent jobs before waiting, and dispatch dependent work after its inputs settle. At checkpoints, compare results across children. Redirect redundant approaches unless replication is intentional, and pass verified findings to children whose work can use them. Review the evidence before integrating results. Resolve conflicts and verify the combined result in the parent session, including required repository checks; separate successes do not establish that their changes work together.

If a job fails, retry only the failed slice rather than rerunning successful work. Adjust its brief, context, tools, model, or scope before retrying.

## Search when full evaluation is expensive

For measurable optimization, agree on the metric, correctness constraints, allowed changes, canonical evaluation, and stopping budget before dispatch. Measure the baseline and its variability. Let workers use profiling or other evidence to choose both a target that can move the overall metric and a fast local check that can rank edits to that target.

Use the fast check to screen candidates, not to declare gains. At promising milestones, have the parent or an independent evaluator apply only the allowed changes in a clean checkout and run the canonical evaluation and correctness checks without worker changes to the checks themselves. Compare the fast check's rankings with confirmed results, discount differences within measurement noise, and revise or replace the check if it starts to favor the wrong candidates.

Promote only confirmed gains. Re-evaluate combined changes under the same conditions before claiming an overall improvement. Stop at the agreed limit and report the best confirmed result separately from any unverified candidates.
