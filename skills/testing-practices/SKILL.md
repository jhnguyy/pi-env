---
name: testing-practices
description: Design functional tests at meaningful responsibility boundaries, select integration evidence, and assess regression coverage. Use when adding, reviewing, consolidating, or removing tests, or when a larger change needs acceptance tests before implementation.
---

# Testing Practices

Prioritize tests that detect meaningful behavioral failures, not tests that merely confirm an edit. Check static wording by inspection. Behavioral tests should survive behavior-preserving refactors.

Find testing guidance in the target repository. Validate configs and templates with native tooling and manual checks.

## Choose what to test

State the expected behavior before choosing assertions. Derive it from requirements and caller needs, not by copying the implementation's calculation. Hand-worked examples or independent references can supply expected results.

Choose a responsibility whose inputs and results you can observe. An internal module can be a useful unit; tests need not enter through the application's public interface. Test the unit's own decisions, relying on established behavior of its dependencies. Use integration tests when the interaction itself needs verification.

Include failure cases that change what callers may safely do next. For example, losing confirmation after an external effect is different from failing before that effect occurred.

Cover the boundary inputs of a behavior (empty, single element, limit, invalid) when each one reaches a different decision in the unit. Agents asked for tests tend to stop at the happy path. Skip boundaries that run the same code.

## Build the scenario

- Keep examples small and independent. Control incidental timing and randomness; wait for readiness signals rather than guessing delays.
- Choose real dependencies or test doubles for the evidence needed. A double must preserve the dependency behavior the tested code relies on. Reuse existing real-dependency evidence unless that behavior changed or remains uncertain.
- Arrange cleanup as fixtures acquire resources, including during partial startup. Attempt independent releases even if one fails, preserving the original failure alongside cleanup errors.
- Account for the whole scenario's resource use. Small tests and serial execution do not by themselves bound aggregate memory use. Check scale separately with explicit limits. Generated artifacts and dynamic inputs may escape automatic test selection.

## Check the result

Assert the result callers rely on. Treat executable configuration as input and test its effect rather than comparing it with a copied object. Name each test for the behavior its assertions establish.

Assert the exact result when the promise is a value. `toBeDefined`, `toBeTruthy`, or a bound such as `>= 0` also pass for wrong values, so use them only when existence or range is the promise. Keep one assertion path per test: branching on the result (`if (ok) expect(A) else expect(B)`) passes whichever way the code behaves, so fix the input that produces each outcome and write a case for each. An assertion that only restates a mock's or fixture's own values tests the setup, so make the double return something the unit must transform or decide on and assert on that.

Wait for the outcome being claimed. Recording a request proves it was sent, not completed. Requesting cancellation does not prove shutdown; wait for cleanup or termination before checking its effects.

When asserting that something did not happen, first establish that the observation can detect it, then check after the operation had its chance to produce the effect. A timeout prevents a stalled test from hanging; it does not prove correct behavior.

## Maintain useful coverage

For a larger change such as a migration, write the acceptance tests that define done first and offer them for review before implementing; they are quicker to judge than the full diff. Where behavior must stay the same, compare old and new results on the same inputs. Do not weaken an agreed acceptance test to make it pass.

Work through one meaningful behavior at a time. Establish a failing expectation before implementation when practical; for a regression, reproduce the failure without the fix. Let the result inform the next test rather than writing speculative batches.

Start from existing coverage and consider rewriting, consolidation, and removal before addition. Assign each behavioral promise an authoritative test boundary. Consumers should test their own decisions, relying on established dependency contracts rather than repeating their tests. Add another test only when it detects a distinct failure that retained coverage cannot detect.

Existing behavior is not automatically a requirement. Remove assertions that protect only incidental wording, layout, or sequencing, and retire obsolete requirements explicitly. Keep ordering checks when order affects a dependency or lifecycle contract. When simplifying tests, identify the meaningful failure each retained scenario detects.

Deliberately break the relevant behavior when that would resolve consequential uncertainty about whether a test detects failure. Do not require this for every edit.

Treat agent-written tests, including your own, as unverified until checked against this guidance. They often assert loosely, restate their own setup, or cover only the happy path, and a passing suite shows none of that. Check each new or changed test for these before relying on it; the [review skill](../review/SKILL.md#match-claims-to-evidence) describes a test-quality pass for larger changes.

Keep temporary diagnostic experiments uncommitted. Retain enough evidence to reproduce consequential results; CI output may suffice. Report what passed and what remains unverified.
