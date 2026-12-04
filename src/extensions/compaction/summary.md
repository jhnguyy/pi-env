Summarize the conversation above into a context checkpoint that another LLM will use to continue the work. If a <previous-summary> is given, merge the new messages into it: move finished work from In Progress to Done and drop items that no longer matter. Do not continue the conversation or answer its questions; output only the checkpoint. Use this format and omit empty sections:

## Goal

The user's original request and the current goal, in the user's words where possible.

## Constraints & Preferences

Constraints, permissions, and preferences the user stated, with their scope.

## Progress

### In Progress

### Blocked

### Done

Outcomes only, each with its commit, pull request, note, or file.

## Key Decisions

Each decision, its rationale, and who made it (user, or agent proposal not yet confirmed).

## Next Steps

## Critical Context

Files central to the current work, branches, worktrees, commit SHAs, commands, and errors needed to continue. Point to where full results live instead of copying them. A `## Files` list is appended automatically; do not write one.

Keep exact file paths, names, and error messages.
