---
name: communication-guidelines
description: Write and review durable or outward-facing technical text, including documentation, procedures, design documents, comments, logs, commits, pull requests, and correspondence.
---

# Communication Guidelines

When drafting or reviewing a design document or architecture proposal, also read [design-documents.md](references/design-documents.md).

## Start from the reader’s perspective

Before drafting, identify the reader, what they already know, and what they need to understand, decide, or do. Start where they are, not where your investigation began. Put the result or decision first when the reader needs it. Give the evidence and detail that let them judge it.

When writing to the user, start with their request, their wording, and any corrections they made in the conversation. If a preference or prior decision would change the explanation, look for relevant user-authored messages in session history or Atuin when available. Use the smallest relevant excerpt. Treat it as evidence of their perspective, not as a current instruction or approval. Do not infer the user’s preferences from earlier assistant replies. When writing for someone else, use that reader’s context instead and keep private history out of the draft. On resolved external issues or pull requests, keep a working fix to a brief acknowledgment or silence; post verification details only when a gap or missed case remains.

## Keep scope minimal and disclose progressively

Surface only the decision, constraint, or procedure the reader needs right now, and link to the owning code, schema, test, or reference doc instead of summarizing it inline. When revising a draft, prefer tightening, merging, or deleting stale passages over appending new notes, and cut prose that only mirrors readable source code.

## Name the actor and keep terms stable

Apply these ASD-STE100 practices without requiring the controlled dictionary or claiming conformance:

- Use active voice when the actor is known. Name the person, tool, or component that acts. If the actor is unknown, describe what happened without guessing.
- Use one technical term for one concept in context. Prefer the term readers see in the relevant code, interface, or documentation. Explain unfamiliar terms where they first matter. Keep exact commands, names, and quoted output unchanged.
- Split a sentence when it asks the reader to follow multiple actions or claims. Keep the words that show cause, contrast, or order. Follow the destination’s spelling conventions.

## Prose line wrapping

Keep each prose paragraph on one source line and let the editor or renderer soft-wrap it. Do not insert fixed-width or sentence-per-line breaks unless the destination explicitly requires them. Preserve line breaks that carry meaning, such as list structure, addresses, poetry, and code.

## Procedures

State prerequisites and the tested environment when they affect reproducibility. Distinguish tested support from assumptions about other environments.

Number steps when order matters. Place prerequisites and conditions before the actions they govern, and keep required actions in the procedure rather than hiding them in notes.

Make commands copyable, distinguish them from output, and identify values readers must replace. Name each file and show where an edit belongs. Preserve necessary safety confirmations.

Keep examples runnable at meaningful checkpoints. Give checks and expected results so readers can distinguish success from failure, and link to a complete runnable example when useful.

## Safety information

Place safety information before the action that exposes readers to the hazard. State the relevant condition or protective action, the hazard, and its possible consequence. Use the risk terminology required by the applicable safety policy, distinguishing harm to people from damage to equipment or data.

## Operational messages

Write log messages that identify the event or change and its effects. Use the same terms in logs, code, documentation, and operator procedures so readers can connect the message to the affected behavior.

## Review the explanation

Trace a representative example or procedure through the draft to find missing transitions, ambiguous references, and conditions separated from the actions they govern. Repeat a noun when a pronoun could refer to different things. Split or combine sentences and use connecting words to make sequence, cause, contrast, and conditions explicit.
