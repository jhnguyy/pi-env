---
name: orchestration
description: Choose, brief, coordinate, and verify delegated work. Use when a task benefits from parallel tracks, independent challenge, resumable milestones, or search under expensive evaluation.
---

# Orchestration

## Decide whether to delegate

Keep work in the parent session when it would take more effort to explain and check the assignment than to do it. Delegate when a separate context keeps a focused task from crowding out the main work, when independent tracks can make progress at the same time, or when a fresh reviewer can challenge a candidate without inheriting its assumptions. The parent keeps responsibility for scope, sequencing, and deciding whether the result is ready.

Give a focused side task to one child while the parent continues work that does not depend on it. Run separate tracks in parallel when each can proceed against an agreed interface or answer a distinct question. If the split is unclear, investigate dependencies before assigning edits. For tightly coupled work, start with one candidate and ask another child to test it against the original requirements. The second child should try to disprove a claim or find a concrete failure so the next revision has something to fix. Run competing investigations in parallel only when comparing them could change the chosen approach. A fixed batch or sequence is enough when the inputs and dependencies are already known.

## Brief each child

Before dispatch, establish what must change, what must stay true, and how the parent will tell. Name a test, benchmark, or review criterion for each material requirement. If a shortcut would invalidate the evidence, say so here: a mock can test a caller's decisions, but it cannot prove the real service works. Agree on the brief before committing significant time or resources. Describe the outcome and the evidence without prescribing an implementation the child should discover.

Check the live `subagent` tool description before dispatch. Confirm which tools and permissions the child has in its target workspace and whether the jobs can actually run in parallel. Separate conversations can still share files, build outputs, and services. Use separate workspaces if jobs would interfere; assign non-overlapping write scopes only when concurrent work can safely share the environment.

Give each child the goal, baseline, and relevant facts, files, and skills. Gather shared evidence once unless independent investigation is the point. Say what it owns, what it may change, and what would invalidate the assignment, such as discovering that a shared interface behaves differently. Limit tool access to what the child needs. Ask for the finding or exact candidate, the checks the child ran and their results, and any assumptions or gaps that affect the next decision. This gives the parent evidence to act on without rereading the child's transcript.

## Adjust the work as evidence arrives

Start tracks when their inputs are ready. Route findings through the parent so each child works from the current decisions. Compare results at checkpoints: redirect duplicate searches unless replication is intentional, and pass verified findings to children who can use them. Give a dependent child the accepted input rather than making it reconstruct someone else's work.

If evidence invalidates the plan, the child stops the affected work and reports what it found, what it already changed, and what needs deciding. The parent replans within scope and lets unaffected work continue. Ask the user only when the decision belongs to them or the next step needs authorization. If a job stalls or fails, check its partial work and effects before retrying just that part, so a retry neither repeats successful work nor assumes the failed attempt changed nothing.

## Verify candidates and the combined result

The parent compares each result with the agreed checks. When a mistake would be costly or the child wrote the checks, the parent or a separate verifier inspects the exact candidate and runs the relevant checks. Verify that the required behavior actually ran and that the candidate did not bypass it or weaken the check. Give independent reviewers the same requirements and candidate. Assign distinct questions when you need different kinds of evidence, and resolve disagreements by checking that evidence rather than counting votes.

Run the required repository checks and verify the combined result against the original requirements. Changes that pass separately can still fail at their shared interface. If evidence is missing or a check fails, keep the result provisional and reopen the affected work or report the blocker. Before stopping, account for outstanding jobs and their effects. Report what passed and what remains unverified.

## Leave a handoff when work will resume later

A fresh session needs to know what it can rely on, not just what the previous session tried. Keep the handoff in the task workspace where local policy allows. Update it before passing work to a new session or when a milestone is accepted or blocked. Record the agreed outcome and checks, the current dependencies, exact references to accepted changes and their verification results, and the next decision or action. Record any plausible approach that was ruled out with the evidence that ruled it out, so the next session does not repeat it. On resume, check that the recorded evidence still applies and do not assume background jobs survived.

## Use a fast check only when full evaluation limits the search

If you can run the full evaluation for each candidate within budget, use it directly. Build a faster check only if the time it saves across candidates can repay the work of building and validating it. The fast check ranks candidates; only the full evaluation can confirm a gain.

1. Agree on the baseline revision, metric, workload, correctness requirements, allowed changes, and time or evaluation budget. Run the full evaluation on the unchanged baseline and measure variability if noise could change the decision. Keep the acceptance checks outside the child's control and reserve capacity for final confirmation. Avoid shared-resource contention that would skew the benchmark.
2. Have each child use profiling or other evidence to choose a target that can move the overall metric and a fast check that can rank changes to it. The fast check should catch obvious correctness failures without having to reproduce the full score. Children try changes in isolation and submit promising candidates with their local results.
3. The parent or a separate evaluator applies only the allowed changes to a clean checkout of the agreed baseline and runs the unchanged correctness checks and full benchmark. Record the exact candidate, conditions, and result. Compare how the two checks rank the same candidates, ignoring differences within measurement noise. Too few comparisons leave the fast check unproven. If it favors the wrong changes, replace it, change targets, or return to full evaluation within the remaining budget.
4. Use the remaining full evaluations on the strongest candidates while leaving room to test distinct approaches. Share confirmed changes that other children can build on. Rerun the full evaluation on combined changes, because gains can interfere. Stop at the agreed limit or target and distinguish the best confirmed result from unverified candidates.

For example, a child reducing parser latency might screen edits on a small input corpus. If an edit wins there but not on the full corpus, it is not a confirmed gain. If the small corpus repeatedly ranks edits differently from the full benchmark, replace it or stop using it. A faster tokenizer and a faster parser stage are only a combined gain if the full benchmark confirms the two changes together without changing output.
