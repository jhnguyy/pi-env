---
name: code-contribution
description: Deliver scoped repository changes with fidelity to user intent, worktree isolation, and verification. Use before modifying a repository or performing branch, commit, push, pull-request, or merge work.
---

# Code Contribution

## Establish scope and isolate work

Locate the target repository root and task worktree before running repository commands. Read its `README.md`, `CONTRIBUTING.md`, and applicable area instructions for the contribution workflow.

Perform repository changes in a dedicated worktree, inspecting Git state before you create or resume it. Other sessions and installed tools may be using the base worktree, so keep it unchanged on the base branch, and avoid worktrees another session may own. Preserve local work and stop if safe synchronization requires a decision that repository policy does not resolve.

## Prefer reduction

Before adding code, check whether removing an unnecessary step, reusing the code that already owns the behavior, or using a built-in capability solves the whole request. Trace affected callers and the contracts they rely on before choosing.

Add an abstraction, option, or dependency only when it meets a current need that a simpler approach cannot meet cleanly. Favor cohesive abstractions that reduce caller coordination over changes that merely shorten the diff.

When one value selects among alternatives, prefer `match` or `switch` over repeated comparisons. For a closed set of cases, let the compiler or linter flag missing cases. Reject unknown input at the boundary. Keep `if` for guards, thresholds, and independent conditions.

## Implement and verify

Implement the requested outcome, then review the whole diff for scope fidelity and simplicity. Leave other work you notice out of the diff and mention it in the report.

While working, run the focused checks for what you changed. Before opening a pull request, run the checks the repository requires once on the finished change, repeating a passing check only when a later edit could affect its result.

Find out whether CI runs before or after merge, and do not defer a check to CI that runs only after.

## Commit and publish

Inspect `git status` and the diff before committing so the commit includes only intended changes.

Prepare pull requests using the repository's contribution guidance and applicable templates.
