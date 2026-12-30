# Notes extension

The extension registers one cross-host `notes` tool when Pi settings contain a `notes` block. It does not register the tool when the block is absent.

Select a provider by ID. The built-in provider reads and writes a local Obsidian vault:

```json
{
  "notes": {
    "provider": "obsidian",
    "vaultPath": "/absolute/path/to/vault"
  }
}
```

An external extension can register a provider such as `notes-assistant`, then select it without Obsidian settings:

```json
{
  "notes": {
    "provider": "notes-assistant"
  }
}
```

Put machine-wide configuration in `~/.pi/agent/settings.json`. A trusted project can override it through `.pi/settings.json`.

## Tool behavior

The `notes` tool addresses notes by path. Its description owns the call shapes the model sees; this section covers behavior the description leaves out.

Four folders carry conventions: `inbox/` holds unclassified captures, `projects/` active plans, `wiki/` maintained knowledge, and `records/` the worklog of completed outcomes.

Reading a folder lists its immediate child folders, with note counts, and files. Two paths read structured items instead:

- `inbox` returns Notes and Follow-ups from `inbox/YYYYMMDD.md` files, oldest first, with each Follow-up's checked state.
- `records`, `records/YYYY`, and `records/YYYY/MM` return `## Worklog` bullets from `records/YYYY/MM/DD.md` files, newest date first.

A trailing slash, as on the folder paths a listing returns, lists files instead of items. Other folders under `inbox/` and `records/` list normally. Reads never mutate notes.

Listings, item reads, and file reads are bounded, and a returned cursor continues only the same path. A long file comes back in pages of at most 1,000 lines or 32 KiB, which stays under the Pi adapter's output limits. A page ends on a line boundary unless a single line exceeds the page, and a file cursor fails if the file changed since the previous page. An item cursor also fails if its daily note changed since the previous page, because resuming by position would skip or repeat items. An item too large for a page comes back as a truncated preview whose `sourcePath` leads to the full text. Before saving a dated append, the tool reads the item back from the note it is about to write. It rejects the append, without changing the note, unless an item read would return the new item whole and every item it returned before, unchanged and in order. Surrounding content matters: an unclosed code fence can hide the item, indented lines below a reused placeholder become part of it, and an unclosed fence in the new text can hide the items after it.

Appending to `inbox` or `records` adds one item under the matching section of the note for the Pi process's system-local date. It creates the note or section when needed and preserves unrelated content. Appending to a file adds text at its end, creating the file if it is missing.

## Shared provider contract

Every provider implements the Promise-based interface in [`domain.ts`](../../packages/notes/domain.ts). List results carry bounded entries and an opaque provider continuation cursor. Existing providers that return one terminal entry array remain compatible while they adopt pagination. The public entry point exports provider types, registration, and canonical provider errors. The interface has no filesystem root, mutation queue, Effect type, note taxonomy, or provider-specific configuration.

`provider-registry.ts` owns the process-wide provider registry. It uses `Symbol.for("@pi-env/notes-providers")` so separate extension bundles share registrations. Providers in the same package can call `registerNotesProvider`. Independently bundled providers can emit `notes:provider:register` with `{ provider }` and respond to `notes:provider:discover`. The discovery handshake supports either extension load order without a runtime package import. The selected provider is resolved when each tool call starts.

The required provider operations are bounded list, read, search, guarded write, and guarded delete. The tool owns folder conventions, path validation, formatting, exact edits, revision preconditions, provider-result validation, and output limits. Providers own storage or transport, cancellation, mutation serialization, and commit-boundary conflict checks.

Reads return a revision. Creating a note requires a null revision precondition. Replacing, editing, or deleting a note requires the revision returned by read. The tool applies exact edits before a revision-guarded write. Exact edits fail without changing the note when text is absent or occurs more than once.

## Obsidian provider

The Obsidian provider exposes Markdown files only. It excludes hidden directories such as `.obsidian/` and `.trash/`. All tool paths are vault-relative. The provider rejects traversal, symbolic-link path segments, and canonical targets in hidden metadata or non-Markdown files.

The vault must be on a trusted local filesystem. Mutations serialize on the canonical target. The provider checks file identity and content immediately before replace or delete. Creation uses an atomic hard link and cannot replace an existing path. Standard filesystem APIs cannot make revision comparison plus replacement atomic against an independent writer. An external writer can still change a path after the final check.

Cancellation prevents work before the rename, link, or delete commit point. A mutation can complete after cancellation reaches that commit point. Replacement preserves the POSIX owner, group, permission bits, and special mode bits. It does not promise to preserve ACLs or extended attributes. The provider bounds note size, query size, result count, and vault inventory.
