---
name: communication-guidelines
description: Write and review durable or outward-facing technical text, including documentation, procedures, design documents, comments, logs, commits, pull requests, and correspondence.
---

# Communication Guidelines

When drafting or reviewing a design document or architecture proposal, also read [design-documents.md](references/design-documents.md).

## Start from the reader’s perspective

Ask what the reader already knows and what they need to understand, decide, or do. Lead with the result or decision when they need it. Give them enough evidence to judge it. In long pull requests and comments, you can use `<details><summary>` within the repository’s template to let readers choose how much detail to open.

When writing to the user, start with their request, wording, and corrections. If a preference or earlier decision would change the explanation, check the user’s own messages in session history or Atuin when available. Use the smallest relevant excerpt. Only the user’s words establish their preferences. Earlier messages provide context, not current instructions or approval.

When writing for someone else, use that reader’s context and keep private history out of the draft. Once a fix works and the external issue or pull request is resolved, a brief acknowledgment or silence usually suffices. Share verification details only if a gap or missed case remains.

## Show who does what

Prefer a verbal style. Choose the verb that says what happens: “The server authenticates each request.” Use a noun when the concept itself matters: “Authentication proves who you are. Authorization determines what you can do.”

When you give directions, describe what readers can do and when. For example, “You can retry once the worker reconnects.” State a limit directly when readers need it to act safely.

Draw on these ASD-STE100 practices without requiring the controlled dictionary or claiming conformance:

- Use active voice when you know who acts. If you know only what happened, say that much.
- Use one technical term for each concept in context. Prefer the term readers see in the code, interface, or documentation. Explain unfamiliar terms where they first matter. Preserve commands, names, and quoted output exactly.
- Split a sentence when it asks readers to follow several actions or claims. Keep the words that show cause, contrast, or order. Follow the destination’s spelling conventions.

## Wrap prose

Keep each paragraph on one source line and let the editor or renderer wrap it. Follow the destination’s explicit wrapping rules. Preserve line breaks that carry meaning, as in lists, addresses, poetry, and code.

## Review the explanation

Read the draft as the intended reader. Can you tell what matters, why, and what could change the conclusion? If you have to piece the answer together, rewrite it before trimming words.

Follow one example or procedure from start to finish. Connect each step to the next. Keep each condition beside the action it governs. Repeat a noun when a pronoun could refer to more than one thing.
