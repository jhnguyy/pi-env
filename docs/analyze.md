# Analyze

Analyze investigates questions about a code change that are better answered by inspecting a project than by adding a standing lint rule. This page shows where to trace a run and where its decisions live.

## On-demand investigations

Find the changed-code investigations under `scripts` in [`package.json`](../package.json), and see [contribution guidance](../CONTRIBUTING.md#verification) for when to run them. When the cost of a scoped investigation matters, trace both [scope selection](../src/analyze/scope.ts), which determines what the run reports on, and [project construction](../src/analyze/program.ts), which determines what it loads.

## Trace a run

The [CLI](../scripts/analyze.ts) and [Pi tool](../extensions/analyze/index.ts) adapt inputs and render results. They meet at the [public boundary](../src/analyze/public.ts), which asks [request policy](../src/analyze/policy.ts) what may run before handing off to the supervisor. Start at this boundary when a request is refused or the two interfaces seem to disagree.

The [supervisor](../src/analyze/supervisor.ts) owns the parent side of the run. Follow the [worker protocol](../src/analyze/protocol.ts) to the [worker entry point](../extensions/analyze/worker-main.ts) and then the [engine](../src/analyze/engine.ts). This boundary keeps project analysis out of the caller's process. Start at the protocol for a malformed or incomplete result; start at the engine for a missing or incorrect finding.

## Trace a failure

A caller settling, a worker terminating, and diagnostic evidence reaching storage are distinct events. A journal entry is evidence about the run, not proof of what the caller received. Read the [supervisor](../src/analyze/supervisor.ts) for how those lifetimes meet, and its [integration tests](../src/analyze/__tests__/supervisor.integration.test.ts) for the failure and cancellation scenarios that protect that relationship.

Follow [diagnostic events](../src/analyze/diagnostics.ts) to the [local journal](../src/analyze/journal.ts) or [trace export configuration](../src/analyze/otel.ts). For the journal location and enablement, read the [supervisor's configuration](../src/analyze/supervisor.ts); for retention, read the journal implementation. Review diagnostic evidence before sharing it.
