---
name: security-review
description: Review a code diff for security regressions and report evidence, impact, and fixes. Use for an explicitly requested security review of code changes.
disable-model-invocation: true
---

# Security Review

Review the requested diff. If no diff is specified, review staged and unstaged tracked changes against `HEAD`. Read the surrounding code before judging a change. Keep the review to source inspection; do not run the changed code or probe running systems.

Ask what security assumptions changed. Can untrusted input reach a sensitive operation, or can a caller now do or see something they couldn't before? Did a safeguard move, weaken, or disappear, including on error paths? Follow the changed behavior to the relevant caller and control rather than applying a generic checklist.

Lead with actionable findings. For each, cite the changed line and relevant control, explain the triggering conditions and impact, and suggest the smallest fix. If you can't establish reachability or impact, say what evidence is missing instead of reporting a confirmed defect. If nothing is supported, say so and note any material limits on what you reviewed.
