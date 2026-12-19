# Documentation conventions

This file owns repository documentation policy.

## Placement

- `README.md` states project purpose, setup choices, and the documentation directory.
- A directory `README.md` states only the directory purpose or entry condition.
- The [`code-contribution` skill](../../skills/code-contribution/SKILL.md) owns the portable contribution method.
- `CONTRIBUTING.md` owns pi-env-specific contribution requirements.
- The [`testing-practices` skill](../../skills/testing-practices/SKILL.md) owns the portable testing method; [testing conventions](testing.md) own pi-env-specific organization, fixtures, and qualification.
- `AGENTS.md` owns coding-agent navigation.
- Keep entry docs (`README.md`, `AGENTS.md`, `CONTRIBUTING.md`) at routing and policy depth; link to `docs/`, `package.json`, schemas, or source files for detail instead of summarizing them.
- Do not add stub headings whose only body is a link to another doc already reachable from `README.md`.
- Keep roadmaps, proposed architecture, migration sequencing, research, and open decisions in project notes, not usage or convention docs.
- When documenting a behavioral requirement, distinguish it from implemented support.

## Navigation and cross-links

Use the file and directory structure as the default catalog. Navigate a directory by filename.

Do not add a sibling-file inventory to a README when the inventory repeats the visible directory structure. Such lists create another source that can become stale.

Create a separate index only when the index adds retrieval information that filenames and folders cannot show. Cross-link a specific dependency or source authority only when the relationship is not clear from the file structure.

## Content, prose, and comments

- The [system prompt](../../setup/templates/APPEND_SYSTEM.md) owns communication values, single ownership of facts, rules, and decisions, and what to document or comment.
- The [communication-guidelines skill](../../skills/communication-guidelines/SKILL.md) owns technical-writing mechanics.
