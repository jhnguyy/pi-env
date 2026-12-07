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

## Collection behavior

Pi-env owns four portable collections. Providers remain storage-neutral and own storage, transport, credentials, revisions, conflicts, and commit behavior.

- Inbox contains unclassified captures.
- Projects contain active plans, owners, status, next actions, and linked tickets.
- Wiki contains maintained knowledge.
- Worklog contains completed outcomes.

### Inbox

Inbox notes use `inbox/YYYYMMDD.md`. An Inbox read without a date returns the earliest nonblank item. A dated read returns Notes and Follow-ups from that date. Results include Follow-up checked state. Reads never mutate note content.

An Inbox write records one Note or unchecked Follow-up for the Pi process system-local date. It creates the daily note or exact level-two section when needed and preserves unrelated content.

### Projects

Project targets are Markdown paths relative to `projects/`. A list returns project documents. A read returns one project document and its revision. Project writes require a null revision for explicit creation or the revision returned by a prior read for update.

Keep only active project state in this collection. Each project document records its plan, owners, status, next actions, and linked tickets. Move completed outcomes to Worklog and maintained knowledge to Wiki.

### Wiki

Wiki targets are relative to `wiki/`. A read without a target lists immediate root children. A folder target lists immediate child folders and Markdown files. A Markdown file target returns its content and revision. Wiki writes require a null revision for explicit creation or the revision returned by a prior read for update.

### Worklog

Worklog items are brief completed-work bullets under `## Worklog` in a dated note. The Worklog collection uses the `worklog` folder and zero-offset `today` shortcut declared by the vault. There is no default layout. Recording uses the Pi process system-local date. Reads support today, an exact ISO date, an inclusive `start..end` range, or `all`. They default to newest-date-first order and can request chronological order.

All collection list results are bounded. A returned opaque cursor continues the same selection. Do not reuse a cursor with a different collection, selector, target, or order.

## Vault shortcuts

Use `capabilities` to list declared folder names or pass `folder` to see its shortcuts, supported actions, and whether each shortcut requires a `key`. Call `list`, `read`, `write`, or `edit` with `folder` and `shortcut` instead of a path or prefix. Directory shortcuts support list; file and date shortcuts support their folder's declared document actions. These declarations govern named operations, not ordinary path access.

Declare shortcuts in one `json` fenced block in `_meta/capabilities.md`. The tool reads it on demand, not at startup or for an ordinary path operation. Missing or invalid declarations and undeclared shortcuts never trigger a fallback.

```json
{
  "version": 1,
  "folders": {
    "worklog": {
      "root": "records",
      "actions": ["read", "write", "edit"],
      "dateFormat": "YYYY/MM/DD",
      "template": "_meta/templates/daily.md",
      "shortcuts": {
        "today": { "kind": "date", "offset": 0 },
        "yesterday": { "kind": "date", "offset": -1 }
      }
    },
    "projects": {
      "root": "projects",
      "actions": ["list", "read"],
      "shortcuts": {
        "overview": { "kind": "file", "path": "{key}/overview.md" },
        "docs": { "kind": "directory", "path": "{key}/docs" }
      }
    }
  }
}
```

Date shortcuts use local calendar-day offsets and `YYYY/MM/DD` or `YYYY-MM-DD`. Paths use letters, digits, underscores, or hyphens in each segment, with `.md` for files. `{key}` substitutes one segment, not a path. An explicit shortcut `write` with `revision: null` and no `content` copies the configured template verbatim. Reads never create notes; edits and replacement writes still require the destination revision.

## Store compatibility

Omit `collection` or select `store` to use the provider-neutral `index`, `list`, `read`, `search`, `resolve`, `write`, `edit`, and `delete` operations. These catchall actions remain available for orientation, global search, notes outside the core collections, and bounded maintenance or migration work. Use collection actions for new Inbox, Projects, Wiki, and Worklog writes.

Each provider supplies a bounded index response for store-specific orientation. Use list as the authoritative inventory when working outside the core collections.

## Shared provider contract

Every provider implements the Promise-based interface in `domain.ts`. List results carry bounded entries and an opaque provider continuation cursor. Existing providers that return one terminal entry array remain compatible while they adopt pagination. The public entry point exports provider types, registration, and canonical provider errors. The interface has no filesystem root, mutation queue, Effect type, note taxonomy, or provider-specific configuration.

`provider-registry.ts` owns the process-wide provider registry. It uses `Symbol.for("@pi-env/notes-providers")` so separate extension bundles share registrations. Providers in the same package can call `registerNotesProvider`. Independently bundled providers can emit `notes:provider:register` with `{ provider }` and respond to `notes:provider:discover`. The discovery handshake supports either extension load order without a runtime package import. The selected provider is resolved when each tool call starts.

The required provider operations are bounded index, list, read, search, guarded write, and guarded delete. A provider can also implement reference resolution. The tool owns portable collection behavior, path validation, formatting, exact edits, revision preconditions, provider-result validation, and output limits. Providers own storage or transport, cancellation, mutation serialization, and commit-boundary conflict checks.

Reads return a revision. Creating a note requires a null revision precondition. Replacing, editing, or deleting a note requires the revision returned by read. The tool applies exact edits before a revision-guarded write. Exact edits fail without changing the note when text is absent or occurs more than once.

## Obsidian provider

The Obsidian provider exposes Markdown files only. It excludes hidden directories such as `.obsidian/` and `.trash/`. All tool paths are vault-relative. The provider rejects traversal, symbolic-link path segments, and canonical targets in hidden metadata or non-Markdown files.

The vault must be on a trusted local filesystem. Mutations serialize on the canonical target. The provider checks file identity and content immediately before replace or delete. Creation uses an atomic hard link and cannot replace an existing path. Standard filesystem APIs cannot make revision comparison plus replacement atomic against an independent writer. An external writer can still change a path after the final check.

Cancellation prevents work before the rename, link, or delete commit point. A mutation can complete after cancellation reaches that commit point. Replacement preserves the POSIX owner, group, permission bits, and special mode bits. It does not promise to preserve ACLs or extended attributes. The provider bounds note size, query size, result count, index orientation, and vault inventory.
