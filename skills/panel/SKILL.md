---
name: panel
description: Coordinate a panel of four Pi subagents on one goal. Use for swarming when evidence needs to move between workers or model variance matters.
---

# Panel

Use the parent session as the coordinator. The workers make local decisions within their briefs; the parent shares findings, assigns new work, and verifies the combined result. Use [ordinary orchestration](../orchestration/SKILL.md) instead when the task splits cleanly and only needs one collection pass.

The Pi `subagent` tool does not provide peer messaging or a shared task queue. Relay findings through the parent in new briefs. Use the [subagent runtime guide](../../docs/subagents.md) for project trust, workspace serialization, and job lifetime. For actual overlap, use distinct eligible workspaces (for example, separate worktrees), not different subdirectories of one checkout. If you cannot isolate work, run it in sequence rather than bypassing the queue or project trust.

## Coordinate the panel

1. **Plan four seats.** Give each seat a useful brief. If the work does not warrant a panel, use ordinary orchestration. Record the acceptance check and allowed side effects. Use Pi's `/scoped-models` roster (also reflected in the subagent model hints when scoped) to choose each seat's `provider/model-id`. For independent judgments, prefer different model families where available and give them the same evidence and acceptance check. For complementary tasks, choose by role, such as a fast scout and a reviewer suited to subtle reasoning. Record what varies and why; different briefs for the same model are not model variance. Reuse a model when that is an intentional control or the only suitable option. The parent roster is a hint, not proof that a child can load a model at its target `cwd`. If an explicit choice fails, report it and decide on a replacement rather than silently falling back. Keep one roster in the parent with each seat's role, model, workspace, job ID, and blocker.
2. **Start ready work.** Use `subagent` with `action: "start"` and an explicit `cwd` when assigning a separate workspace. Brief each worker on its scope, what others own, and what would change the plan. Give edit tasks one writer per worktree. For read-only analysis of self-contained inputs, consider a small snapshot at a known revision instead of a full worktree. Use a worktree when the task depends on project context or tooling. Ask for a short finding, evidence (path, diff, or commit), what the worker verified, and what should change next. If a worker hits a blocker that affects another task, have it return rather than wait for a peer.
3. **Route evidence as it arrives.** Use `list` or `status` to check progress, `result` to collect a finished job, and `wait` when a job blocks the next decision. An accepted `start` is not proof a job is running. Update pending briefs with the smallest useful evidence and say where to find the artifact from the worker's workspace. Keep a dependent brief pending until its inputs are ready; do not wait for unrelated jobs. If a finding invalidates an active task, mark its output stale or cancel it; check for partial changes before reassigning its scope.
4. **Integrate and stop.** The parent checks the artifacts against the original goal, integrates compatible changes, and runs the acceptance check on the combined result. Stop when the check passes, the four briefs are exhausted, or progress needs a user decision. Collect or cancel outstanding jobs, check their terminal status, and report what passed and what remains unresolved. Cancellation does not roll back earlier effects.

For example, when renaming a configuration key, start the parser investigator and consumer investigator together. Give both findings to the implementer so they can account for any launcher that still emits the old key. Then send the resulting change to the verifier to check the launcher and parser together.

If efficiency matters, measure time to an accepted result, recorded parent and child usage, and workspace and transcript size. Compare against the same acceptance check without a panel before claiming savings.
