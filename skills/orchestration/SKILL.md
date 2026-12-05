---
name: orchestration
description: Choose, brief, coordinate, and verify delegated work. Use when a task benefits from parallel tracks, independent challenge, resumable milestones, or search under expensive evaluation.
---

# Orchestration

Keep the work in the parent session unless a separate context, parallel execution, or an independent check is worth the coordination cost. The parent owns scope, sequencing, integration, and the decision that the work is complete. A child's completion report is a handoff, not acceptance.

## Agree on the outcome and choose a pattern

Before dispatch, state the desired outcome, what must stay true, what may change, and how to tell whether each material requirement is met. Name the check for each requirement: a test, a benchmark, or an explicit review criterion when a runnable check is not available. Agree on limits and when to ask the user for a decision. If a shortcut such as substituting a mock for real execution would defeat the purpose of the task, say so before work starts. For long or costly work, get agreement on this brief before committing resources or making changes. Specify what to achieve and how to check it without prescribing an implementation the worker should discover.

Choose the smallest pattern that fits:

| Work                                     | How to coordinate                                                                                                                                                                                                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A focused side task                      | Give one child a bounded investigation, check, or change. Continue independent work in the parent and check the result at the handoff.                                                                                                                                                  |
| Independent tracks                       | Give each child a distinct question or write scope and agree on shared interfaces before dispatch. Start ready tracks together; wait for their outputs only where a later step needs them. For repeatable work with known inputs and dependencies, a fixed batch or sequence is enough. |
| A hard, tightly coupled problem          | Start with one candidate. Give a second child the original requirements and the candidate; ask it to probe a failure mode, edge case, or competing explanation. Revise with that evidence and recheck. Parallelize competing investigations only when comparing them would help.        |
| A project with multiple milestones       | Use the appropriate pattern within each milestone. Define the evidence that unlocks dependent work and record verified progress so another session can take over.                                                                                                                       |
| A measurable search with slow evaluation | Let isolated workers discover promising targets and cheap checks, but use the full evaluation to accept gains. Follow the search method below.                                                                                                                                          |

If you cannot tell what can proceed independently, start with bounded, read-only discovery. Ask children what they found, what depends on what, and how they would check a proposed split. Use that evidence before assigning implementation tracks.

## Dispatch and steer

Inspect the live `subagent` tool description before dispatch. Check that the target workspace, tools, and permissions are available and that the runtime can actually run the jobs in parallel. Separate contexts do not isolate files, build outputs, or shared services. Use separate workspaces for overlapping edits or interfering operations; use non-overlapping write scopes only when the shared environment can support them.

Give each child a brief with:

- **Goal and inputs:** the question or outcome, the relevant baseline, and only the facts, files, and skills it needs. Gather common evidence once unless independent investigation is the point.
- **Boundaries:** what it owns or must not touch, whether it can write, and what would invalidate its assignment, such as finding that an agreed interface behaves differently. Grant only the tool access the assignment needs.
- **Handoff:** the finding or exact artifact to integrate, checks run and their results, and any assumptions, blockers, or unverified claims. A dependent child should receive the accepted input, not have to recover it from another transcript.

Keep child contexts separate and route findings and decisions through the parent. At checkpoints, compare tracks, redirect duplicates unless replication is intentional, and pass confirmed findings where they change another track's next step.

When evidence invalidates the plan, the child stops the affected work and reports what it found, what it already changed, and what needs deciding. The parent replans within the agreed scope and lets unaffected work continue. Ask the user only when the decision belongs to them or the next step needs authorization. If a job stalls or fails, check its work and effects before retrying only the failed slice.

## Accept results and preserve progress

Compare each handoff with the agreed checks. When an error would be costly or the implementer chose the checks, have the parent or a separate verifier inspect the exact artifact and run the relevant checks rather than relying on the implementer's summary. Confirm that the required path actually ran and that the candidate did not bypass the behavior or weaken the check. Give independent reviewers the same requirements and candidate, with distinct questions when you need different kinds of evidence. Resolve disagreements against the evidence, not by vote.

Integrate accepted results and verify the combined candidate against the original requirements, including required repository checks. Separate passes don't prove that changes work together. If required evidence is missing or a check fails, keep that result provisional, reopen the affected slice, or report the blocker. When stopping, account for outstanding jobs and their effects. Say what passed and what remains unverified.

For work that spans milestones or sessions, keep a handoff in the task workspace at a location allowed by local policy. Record the agreed outcome and checks, the current milestone and dependencies, exact references to accepted artifacts, verification outcomes, unresolved decisions, and the next action. Keep material rejected approaches with the evidence that ruled them out and any reusable findings, so the next worker does not repeat them. Update the handoff when a milestone is accepted or blocked and before handing off. On resume, check that the artifacts and evidence still match the current state; don't assume background jobs survived.

## Search when full evaluation is expensive

Use the full evaluation directly when it is cheap enough. Otherwise, use the two loops below only if you expect enough candidate attempts to repay the cost of building and checking a faster proxy.

1. **Set the evaluation contract.** Identify the baseline revision, metric and workload, correctness requirements, allowed changes, and the time or evaluation budget. Run the full evaluation on the unchanged baseline and measure variability when noise can affect the decision. Reserve capacity for final confirmation. Keep the acceptance checks outside the worker's control, and avoid shared-resource contention that would change the measurement.
2. **Screen quickly in each worker.** Ask workers to profile or gather other evidence and choose both a target with room to move the overall metric and a cheap check for that target. The check needs to catch obvious correctness failures and rank candidate edits, not reproduce the full score. Workers try changes in isolation and submit promising exact candidates with their local evidence; local gains stay provisional.
3. **Confirm and check for drift.** Have the parent or an independent evaluator apply only the allowed changes to a clean checkout of the agreed baseline and run the unchanged correctness checks and full benchmark. Record the candidate, conditions, and result. Compare the proxy's ordering with the full results for the same candidates, ignoring differences within measurement noise. Too few comparable results means the proxy is unproven, not validated. If the proxy starts favoring the wrong edits, rebuild it, change targets, or fall back to full evaluation within the remaining budget.
4. **Steer, combine, and stop.** Spend scarce full evaluations on candidates with the strongest evidence while keeping room for distinct approaches. Share confirmed changes when another worker can build on them. Evaluate merged changes together; individually confirmed gains can interfere. Stop at the agreed limit or target, and report the best confirmed result separately from any unverified candidates.

For example, to reduce parser latency without changing output, workers might profile separate stages and use a small corpus to screen changes. The evaluator runs the full corpus and output checks on a clean build. If a change only wins on the small corpus, it is not a confirmed gain; if the small corpus repeatedly ranks changes differently, replace it or stop using it. If changes to two stages pass separately, run the full checks on the combined patch before reporting its latency.
