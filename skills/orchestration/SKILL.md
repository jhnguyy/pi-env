---
name: orchestration
description: Delegate work to subagents and integrate their results. Use when splitting work across children, running independent reviews, or coordinating parallel or dependent tracks.
---

# Orchestration

## Decide whether to delegate

Delegate when a child can work without the parent's context, when tracks can proceed at the same time, or when a judgment should be independent of the reasoning that produced the work. Keep the work in the parent when the child would need most of the parent's context, or when the parent would repeat the child's investigation to trust it.

Divide work by the context each part needs, not by job title. When edits will be combined, give children distinct scopes. For exploratory work, begin with a few children and widen when their results show a better split.

## Choose how to delegate

Keep the parent on its current model. Check what this session can actually use before promising a route:

- For a second model's judgment, select it on a fresh subagent. Give it only the tools and context the task needs.
- For a scoped worker, check that the requested operation and artifact fit its grant. Keep the job reference and collect the result in the originating conversation. A proposal is not approval, and dispatch is not completion.
- For an interactive client, offer the person a short handoff with the intended machine and folder. Check who can see or control the terminal before sharing anything. Opening a terminal does not transfer the conversation or establish that the client is signed in.

If a requested route is unavailable, explain the gap rather than silently changing models, widening access, or moving private context elsewhere.

## Brief the child

Brief a child as you would a capable peer taking over part of the work. Pass along the outcome, constraints, completion criteria, and context it cannot easily recover. A reference to the relevant artifact and the question you want answered are often enough. Leave the investigation and implementation to the child unless the approach itself matters.

Pass on the artifact or finding a later child needs, not the transcript that produced it. Include why a plausible approach failed, or the next child may repeat it.

If jobs need to run at the same time, check whether the runtime will queue them. Use separate worktrees when edits or builds would interfere.

## Integrate the results

The parent remains responsible for what it integrates or reports as verified. Separate passes do not show that the parts work together, so check the combined result against the original requirements.

When you send work back, name the specific failure and limit the rounds.

Weigh a child's objection on its evidence. It is neither an instruction nor the user's approval. When a finding invalidates an assumption, revise the work that depends on it and leave unrelated work moving.

If a step fails, check its partial effects before retrying it. If a run spans sessions, retain the current decision, verified artifacts, and what can start next.
