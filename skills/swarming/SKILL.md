---
name: swarming
description: Coordinate a swarm of Pi subagents on one goal when findings from one worker should change what others do next. Use for swarming or multi-agent work that needs repeated handoffs.
---

# Swarming

Use the parent session as the coordinator. The workers make local decisions within their briefs; the parent shares findings, assigns new work, and verifies the combined result. Use [ordinary orchestration](../orchestration/SKILL.md) instead when the task splits cleanly and only needs one collection pass.

The Pi `subagent` tool does not provide peer messaging or a shared task queue. Relay findings through the parent in new briefs. Use the [subagent runtime guide](../../docs/subagents.md) for project trust, workspace serialization, and job lifetime. For actual overlap, use distinct eligible workspaces (for example, separate worktrees), not different subdirectories of one checkout. If you cannot isolate work, run it in sequence rather than bypassing the queue or project trust.

## Coordinate the swarm

1. **Set the goal and stopping rule.** Record the acceptance check, allowed side effects, and a limit on concurrent jobs and rounds. Keep one roster in the parent with each task's owner, workspace, job ID, and any blocker. Keep it in the session unless local policy or the user calls for a durable record.
2. **Start with independent slices.** Use `subagent` with `action: "start"` and an explicit `cwd` when assigning a separate workspace. Brief each worker on its scope, what others own, and what would change the plan. Give edit tasks one writer per worktree. Ask workers to return the finding or change, evidence (path, diff, or commit), what they verified, and what should change next. If a worker hits a blocker that changes another task, have it return rather than wait for a peer.
3. **Route evidence as it arrives.** Use `list` or `status` to check progress, `result` to collect a finished job, and `wait` when a job blocks the next decision. An accepted `start` is not proof a job is running. Pass the relevant evidence to the next worker in a fresh brief, including where to find it from that worker's workspace. Start unblocked work without waiting for unrelated jobs. If a finding invalidates an active task, mark its output stale or cancel it; check for partial changes before reassigning its scope.
4. **Integrate and stop.** The parent checks the artifacts against the original goal, integrates compatible changes, and runs the acceptance check on the combined result. Stop when the check passes, the limit is reached, or progress needs a user decision. Collect or cancel outstanding jobs, check their terminal status, and report what passed and what remains unresolved. Cancellation does not roll back earlier effects.

For example, when renaming a configuration key, start a parser investigation and a consumer inventory independently. If the inventory finds a launcher that still emits the old key, include that evidence in the parser implementation brief. Have the verifier check the launcher and parser together rather than accepting their isolated tests as proof.
