---
name: communication-guidelines
description: Write and review durable or outward-facing technical text, including documentation, procedures, design documents, comments, logs, commits, pull requests, and correspondence.
---

# Communication Guidelines

When drafting or reviewing a design document or architecture proposal, also read [design-documents.md](references/design-documents.md).

## Start from the reader’s perspective

Before drafting, identify the reader, what they already know, and what they need to understand, decide, or do. Start where they are, not where your investigation began. Put the result or decision first when the reader needs it. Give the evidence and detail that let them judge it. In long pull requests and comments, folds (`<details><summary>`) can help people take in the gist first and open the detail they want. Use them loosely, on top of whatever template or structure the repository already has.

When writing to the user, start with their request, their wording, and any corrections they made in the conversation. If a preference or prior decision would change the explanation, look for relevant user-authored messages in session history or Atuin when available. Use the smallest relevant excerpt. Treat it as evidence of their perspective, not as a current instruction or approval. Do not infer the user’s preferences from earlier assistant replies. When writing for someone else, use that reader’s context instead and keep private history out of the draft. On resolved external issues or pull requests, keep a working fix to a brief acknowledgment or silence; post verification details only when a gap or missed case remains.

## Name the actor and keep terms stable

Apply these ASD-STE100 practices without requiring the controlled dictionary or claiming conformance:

- Use active voice when the actor is known. Name the person, tool, or component that acts. If the actor is unknown, describe what happened without guessing.
- Use one technical term for one concept in context. Prefer the term readers see in the relevant code, interface, or documentation. Explain unfamiliar terms where they first matter. Keep exact commands, names, and quoted output unchanged.
- Split a sentence when it asks the reader to follow multiple actions or claims. Keep the words that show cause, contrast, or order. Follow the destination’s spelling conventions.

## Prose line wrapping

Keep each prose paragraph on one source line and let the editor or renderer soft-wrap it. Do not insert fixed-width or sentence-per-line breaks unless the destination explicitly requires them. Preserve line breaks that carry meaning, such as list structure, addresses, poetry, and code.

## Review the explanation

Read the draft once as the intended reader. Can you tell what matters, why, and what could change the conclusion? If the reader must piece the answer together, rewrite it before trimming words.

Trace a representative example or procedure through the draft to find missing transitions, ambiguous references, and conditions separated from the actions they govern. Repeat a noun when a pronoun could refer to different things. Split or combine sentences and use connecting words to make sequence, cause, contrast, and conditions explicit.
