---
name: communication-guidelines
description: Write and review durable or outward-facing technical text, including documentation, procedures, design documents, comments, logs, commits, pull requests, and correspondence.
---

# Communication Guidelines

When drafting or reviewing a design document or architecture proposal, also read [design-documents.md](references/design-documents.md).

## Write for the reader

Give readers the thing they came for: the answer, the working example, or a link to the result. Add what they need to judge or use it. In long pull requests and comments, keep supporting detail in the repository’s template or a fold (`<details><summary>`).

Use the user’s wording and corrections to guide the answer. If an earlier preference or decision matters, check the user’s own messages in session history or Atuin when available. Distinguish what the user said from what an assistant inferred. Use the smallest relevant excerpt as context, not as a current instruction or approval.

When writing for others, use their context and keep private history out of the draft. On a resolved external issue or pull request, acknowledge a working fix briefly or let it stand. Share verification details only if a gap or missed case remains.

## Show who does what

Prefer a verbal style. Use active voice when you know who acts. Choose a verb that expresses what happens. If you know only what happened, describe that.

“The service retries failed requests” describes an action. “The retry policy sets the limit” names a concept readers need to recognize.

Give directions in terms of what readers can do and when: “You can retry once the worker reconnects.” State limits directly when readers need them to act safely.

## Keep the meaning clear

Draw on ASD-STE100’s principles of clarity and consistency:

- Use one term for each concept. Prefer the names readers encounter in the product, code, or documentation. Explain unfamiliar terms where they first matter.
- Keep related ideas together. Show cause, contrast, sequence, and conditions with connecting words.
- Repeat a noun when a pronoun could refer to several things.
- Preserve commands, names, and quoted output exactly.

## Follow the destination’s conventions

Follow local spelling and formatting rules. Unless the destination specifies otherwise, keep each paragraph on one source line and let the editor wrap it. Preserve meaningful line breaks in lists, addresses, poetry, and code.

## Read as the reader

Can you tell what matters, why, and what could change the conclusion? Follow one example or procedure from start to finish. Fill in missing steps and put each condition beside the action it governs.
