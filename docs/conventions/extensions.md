# Extension conventions

## Runtime shape

Extensions compile to `dist/index.js` Node ESM bundles for fast load times. Pi never loads source files in `src/extensions/*/` directly at runtime.

Pi loads this repository's extensions, skills, and themes only through [`package.json#pi`](../../package.json) once setup registers the checkout. Keep shipped resources out of `.pi/` and `.agents/`: Pi auto-discovers those in any trusted project, so every worktree would load a second copy beside the registered package.

Each active extension should have:

1. `src/extensions/<name>/index.ts` with the default export
2. `src/extensions/<name>/package.json` with name `@pi-env/<name>` and `"type": "module"`
3. `src/extensions/<name>` in both `package.json#workspaces` and `package.json#pi.extensions`

Add permanent tests only when they protect a capability, regression, or safety invariant. Do not require a test file only to satisfy an extension layout rule.

## Lifecycle contract

Use `scripts/extension-manifest.mjs` as the shared lifecycle contract. It normalizes package paths, source entries, runtime bundles, sidecars, workspace membership, and active extension sets for build, cleanup, and install verification.

`pi-build.config.json` holds build-only details such as external packages and sidecar bundles. Pi peer packages are externalized so the runtime copies provided by pi are used instead of bundled duplicates.

Use `package.json` scripts as the source of truth for build, test, cleanup, and verification commands.

[Repository hydration](../../scripts/hydrate.mjs) owns install-time artifact preparation. See the [setup integration](../setup.md#runtime-integration) rather than duplicating its sequencing here. Install/setup does not run the full verification portfolio.

## Tool output shape

Keep tool output context-economical:

- Prefer compact navigation and metadata outputs first.
- Use opt-in detail views for larger data.
- Never return raw generated artifacts, large logs, or full session JSONL unless that is explicitly the tool's purpose and truncation is enforced.

Register each model-facing Pi tool through `src/packages/pi/tool-rendering/tool-render.ts` or a shared registration helper that uses it. Each public tool must provide its complete model-facing `description`, a compact `renderCall`, and a `renderResult` for collapsed and expanded output. Run-scoped native `ToolDefinition` values do not own parent transcript rows and do not need these renderers.

Keep transcript framing and alignment in the [shared renderer](../../src/packages/pi/transcript/), and keep tool-specific content in the tool's renderer. Use `compactToolCallRenderer` from [`tool-render.ts`](../../src/packages/pi/tool-rendering/tool-render.ts) when a tool needs to supply its own argument preview.

Use `shortDescription` for compact prose without changing the expanded output. Apply ANSI-safe viewport truncation when rendering the component.

Thread the host's injected `KeybindingHints` through renderer helpers: tool renderers receive them in `context`, and message/entry renderers in `options`. Derive tool-render boundary types from Pi's native callback context and `ToolRenderResultOptions`, selecting only the fields consumed or forwarded. Pi 1.5 does not re-export `ToolRenderContext`; the shared `NativeToolRenderContext` derives it from `ToolDefinition["renderResult"]`. Use `context.isError`, not a field on the host's `{ content, details }` result. Leaf helpers that only format hints can depend on `KeybindingHints`. Helpers that use or forward context must require it, including direct callers and test fixtures. Do not import global `keyHint`/`keyText` or substitute a default key: a bundled package copy may not share the host's bindings. An empty `keyText("app.tools.expand")` means the binding is disabled; omit the hint and its decoration without calling `keyHint`.

For inline custom dialogs that wait for an answer, follow upstream [custom screens and overlays](https://pi.dev/docs/tui#use-custom-screens-and-overlays) and set `blocked`. Overlays ignore that option; the `/subagents` overlay does not need it.

## Settings boundary

Read extension settings through Pi's `pi.getSettings()`. Pi owns settings file IO, path resolution (`getAgentDir()/settings.json` and `<cwd>/.pi/settings.json`), deep-merging global and project layers, preserving custom extension keys, and enforcing `isProjectTrusted()`. Do not read `.pi/settings.json` directly from disk in extensions.

`pi.getSettings()` returns Pi's in-memory effective settings snapshot (refreshed on `/reload` or project-trust changes, not automatically on out-of-band file edits). If a settings file contains malformed JSON, Pi records a load error rather than throwing from `pi.getSettings()`: on initial load it omits the broken layer, while on reload it retains previously loaded values for that layer. `pi.getSettings()` is an extension runtime action and cannot be called during extension loading; read settings inside runtime callbacks such as `session_start`, `agent_settled`, tool `execute`, or command `handler`.

Use `src/packages/pi/settings/settings.ts` at the consumer boundary for:

- Effect Schema decoding of an extension block from `pi.getSettings()` via `decodeSettingsBlockEffect` / `decodeSettingsBlockSync` (and `hasSettingsBlock` when presence activates an extension). Non-object values and schema failures fail as `SettingsDecodeError` with `source: "effective"` and the block `key`.
- Decoding a block from global settings alone via `decodeGlobalSettingsBlockEffect`, when a project must not override the user's choice. Combine it with the effective block so a project can still turn a feature off.
- Locked, atomic global `settings.json` updates via `updateGlobalSettingsBlockEffect` when an extension persists user defaults (for example `/share-private`). Because `pi.getSettings()` can lag out-of-band writes, use its `validate` hook under the lock before initializing defaults so concurrent sessions do not silently overwrite existing settings. Global file read, JSON/root, and write failures fail as `SettingsReadError`, `SettingsDecodeError`, or `SettingsWriteError` with exact `path`; symlinked settings files are refused.

Pi owns model availability and native model-selection settings. [Subagents](../subagents.md) own their advertised model roster and decode their `subagent` settings block at the consumer boundary. Model annotations are descriptive selection guidance, not approval tags or delegation permissions. The optional annotation reader decodes `modelAnnotations` and `extensions` from `pi.getSettings()` and returns no annotations when settings cannot be decoded.

## Native tool registration

Use native Pi registration for public tools. When a domain contract needs the shared cwd, cancellation, and progress adapter, use [registerContractTool](../../src/packages/pi/tool-adapter/register-contract-tool.ts):

```ts
registerContractTool(pi, {
  contract,
  piOptions: {
    renderCall,
    renderResult,
  },
});
```

Put a tool's primary usage guidance and preconditions in its `description`; see [system instructions](../setup.md#system-instructions) for how `promptSnippet` and `promptGuidelines` are expanded into `{{tools}}`.

Import schema builders and types from `typebox` in library and bundled code. Pi's extension loader maps `@earendil-works/pi-ai` to a compatibility entry that also supplies TypeBox, but ordinary Node imports do not use that mapping. Use native `Type.Enum(values, { type: "string", ...annotations })` for string enums to preserve literal inference and a provider-compatible flat enum. Do not depend on loader-only exports or private compatibility paths.

Pi validates tool arguments as JSON Schema, not through TypeBox-specific refinements, codecs, or format registries. Keep non-JSON-Schema constraints at execution boundaries. See upstream [tool parameter schemas and TypeBox](https://pi.dev/docs/extensions#tool-parameter-schemas-and-typebox) for coercion and validation semantics.

Declare `parameters` as one top-level object. Some provider adapters, including Pi's Anthropic adapter, send only top-level `properties` and `required`, so a top-level union reaches the model as an empty object. Check per-action combinations at execution, as the [notes contract](../../src/extensions/notes/contract.ts) does.

The helper adapts the contract and registers one native tool. It does not publish a second AgentTool or maintain a process-wide tool catalog. Native execution supplies each invocation's cwd, signal, and progress callback.

Pass run-private definitions through `ResolvedSubagentRun.customTools` at the [native execution entrypoint](../../src/extensions/subagent/execute.ts). Select their names with `toolNames`; an explicit empty selection enables no tools. Do not publish run-bound callbacks globally. Native child sessions load ordinary extensions and receive only their run's supplied definitions.

Use the [tool adapter tests](../../src/packages/pi/tool-adapter/__tests__/tool-contract.test.ts) for invocation context, cancellation, and progress, and representative native tool tests, such as [closeout](../../src/extensions/git-workflow/__tests__/closeout.integration.test.ts), for execution behavior. State side effects and operational limits in safety-sensitive descriptions.

[Child creation context](../../src/packages/pi/child-context/child-context.ts) identifies target cwd and agentDir across native loading and independently bundled extensions. Root orchestration factories return early in that scope. Do not change process cwd or environment variables to identify a child.

## Tools shared with Durable

Define the parameter schema and execution with the host-neutral [defineToolContract](../../src/packages/tool-contract/tool-contract.ts) factory. It rejects cancellation before execution starts. Once admitted, the executor receives the signal and owns settlement; the adapters do not race work against an abort. Keep provider acquisition and configuration at the host boundary.

A Durable host can import the built `@pi-env/notes/contract` and `pi-env/pi-durable-contract` exports without loading Coding Agent or TUI:

```ts
import { createNotesContract } from "@pi-env/notes/contract";
import { toDurableTool } from "pi-env/pi-durable-contract";

const notes = toDurableTool(createNotesContract(provider), { replay: "unsafe" });
```

The host supplies `provider` and installs `notes` in its extension registry. The adapter maps invocation context, progress, and JSON-compatible details. Choose replay policy explicitly: a tool that can leave an uncertain external mutation must not automatically run again.

## Cross-extension singletons

Store shared services on `globalThis`, not at module level. Module-level variables are per-bundle. `globalThis` is process-wide.

Hide the global behind a small registry or helper module. Expose explicit test reset hooks when tests need isolation. Do not make tests delete global keys directly.
