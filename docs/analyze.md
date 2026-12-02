# Analyze

Analyze investigates questions about a code change that are better answered by inspecting a project than by adding a standing lint rule. This page shows where to trace a run and where its decisions live.

## On-demand investigations

Find the changed-code investigations under `scripts` in [`package.json`](../package.json), and see [contribution guidance](../CONTRIBUTING.md#verification) for when to run them. When the cost of a scoped investigation matters, trace both [scope selection](../src/packages/code-analysis/scope.ts), which determines what the run reports on, and [project construction](../src/packages/code-analysis/program.ts), which determines what it loads.

## Trace a run

The [CLI](../scripts/analyze.ts) and [Pi tool](../src/extensions/analyze/index.ts) adapt inputs and render results. They meet at the [public boundary](../src/packages/code-analysis/public.ts), which asks [request policy](../src/packages/code-analysis/policy.ts) what may run before handing off to the supervisor. Start at this boundary when a request is refused or the two interfaces seem to disagree.

The [supervisor](../src/packages/code-analysis/supervisor.ts) owns the parent side of the run. Follow the [worker protocol](../src/packages/code-analysis/protocol.ts) to the [worker entry point](../src/extensions/analyze/worker-main.ts) and then the [engine](../src/packages/code-analysis/engine.ts). This boundary keeps project analysis out of the caller's process. Start at the protocol for a malformed or incomplete result; start at the engine for a missing or incorrect finding.

## Trace a failure

A caller settling, a worker terminating, and diagnostic evidence reaching storage are distinct events. A journal entry is evidence about the run, not proof of what the caller received. Read the [supervisor](../src/packages/code-analysis/supervisor.ts) for how those lifetimes meet, and its [integration tests](../src/packages/code-analysis/__tests__/supervisor.integration.test.ts) for the failure and cancellation scenarios that protect that relationship.

Follow [diagnostic events](../src/packages/code-analysis/diagnostics.ts) to the [local journal](../src/packages/code-analysis/journal.ts) or [trace export configuration](../src/packages/code-analysis/otel.ts). For the journal location and enablement, read the [supervisor's configuration](../src/packages/code-analysis/supervisor.ts); for retention, read the journal implementation. Review diagnostic evidence before sharing it.
