import { Type, type Static, type TSchema } from "typebox";
import { Check, Errors } from "typebox/value";
import {
  defineToolContract,
  type DomainToolContext,
  type DomainToolResult,
} from "../../packages/tool-contract/tool-contract";
import {
  DEFAULT_COLLECTION_LIMIT,
  MAX_COLLECTION_LIMIT,
  MAX_COLLECTION_RESULT_BYTES,
  appendSectionItem,
  decodeCursor,
  encodeCursor,
  extractInboxItems,
  extractWorklogItems,
  inboxDateFromPath,
  inboxPath,
  localDate,
  newInboxNote,
  newWorklogRecord,
  page,
  projectItems,
  projectTarget,
  recordDateFromPath,
  recordPath,
  requireIsoDate,
  wikiChildren,
  wikiTarget,
  worklogSelection,
  type InboxItemKind,
  type WorklogItem,
} from "./collection-policy";
import {
  MAX_APPEND_LENGTH,
  MAX_EDIT_ITEMS,
  MAX_EDIT_TEXT_LENGTH,
  MAX_INDEX_BYTES,
  MAX_INDEX_ENTRIES,
  MAX_LIST_CURSOR_LENGTH,
  MAX_NOTE_BYTES,
  MAX_NOTE_COUNT,
  MAX_REVISION_LENGTH,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_RESULTS,
  NotesProviderError,
  type ExactEdit,
  type NoteDocument,
  type NoteEntry,
  type NoteSearchResult,
  type NotesIndex,
  type NotesListResult,
  type NotesMutationResult,
  type NotesProvider,
} from "./domain";

export const MAX_DETAIL_ITEMS = 200;
const MAX_COLLECTION_DOCUMENTS_PER_READ = 32;
const MAX_PROVIDER_LIST_PAGES = 100;
export const NOTES_ACTIONS = [
  "index",
  "list",
  "read",
  "search",
  "resolve",
  "write",
  "edit",
  "delete",
  "record",
] as const;

export const NOTES_COLLECTIONS = ["store", "inbox", "projects", "worklog", "wiki"] as const;
const NOTES_STORE_ACTIONS = NOTES_ACTIONS.filter((action) => action !== "record");

const collectionLimitParameter = () =>
  Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_COLLECTION_LIMIT }));
const continuationCursor = () => Type.Optional(Type.String({ maxLength: MAX_LIST_CURSOR_LENGTH }));
const revisionPrecondition = () =>
  Type.Union([Type.String({ maxLength: MAX_REVISION_LENGTH }), Type.Null()]);

/** Strict argument contract: one object per supported collection and action. */
export const NOTES_VARIANTS = Type.Union([
  Type.Object(
    {
      collection: Type.Optional(Type.Literal("store")),
      action: Type.Enum(NOTES_STORE_ACTIONS, { type: "string" }),
      path: Type.Optional(Type.String({ maxLength: 1_024 })),
      prefix: Type.Optional(Type.String({ maxLength: 1_024 })),
      query: Type.Optional(Type.String({ maxLength: MAX_SEARCH_QUERY_LENGTH })),
      limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_DETAIL_ITEMS })),
      cursor: Type.Optional(Type.String({ maxLength: MAX_LIST_CURSOR_LENGTH })),
      reference: Type.Optional(Type.String({ maxLength: 256 })),
      content: Type.Optional(Type.String({ maxLength: MAX_NOTE_BYTES })),
      revision: Type.Optional(revisionPrecondition()),
      edits: Type.Optional(
        Type.Array(
          Type.Object({
            oldText: Type.String({
              maxLength: MAX_EDIT_TEXT_LENGTH,
              description: "Text that must occur exactly once in the document.",
            }),
            newText: Type.String({ maxLength: MAX_EDIT_TEXT_LENGTH }),
          }),
          { maxItems: MAX_EDIT_ITEMS },
        ),
      ),
      append: Type.Optional(Type.String({ maxLength: MAX_APPEND_LENGTH })),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("inbox"),
      action: Type.Literal("read"),
      date: Type.Optional(Type.String({ maxLength: 10 })),
      limit: collectionLimitParameter(),
      cursor: continuationCursor(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("inbox"),
      action: Type.Literal("write"),
      kind: Type.Enum(["note", "followup"], { type: "string" }),
      text: Type.String({ maxLength: MAX_APPEND_LENGTH }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("projects"),
      action: Type.Literal("list"),
      limit: collectionLimitParameter(),
      cursor: continuationCursor(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("projects"),
      action: Type.Literal("read"),
      target: Type.String({ maxLength: 1_015 }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("projects"),
      action: Type.Literal("write"),
      target: Type.String({ maxLength: 1_015 }),
      content: Type.String({ maxLength: MAX_NOTE_BYTES }),
      revision: revisionPrecondition(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("worklog"),
      action: Type.Literal("read"),
      selector: Type.Optional(Type.String({ maxLength: 32 })),
      order: Type.Optional(Type.Enum(["newest", "chronological"], { type: "string" })),
      limit: collectionLimitParameter(),
      cursor: continuationCursor(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("worklog"),
      action: Type.Literal("record"),
      text: Type.String({ maxLength: MAX_APPEND_LENGTH }),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("wiki"),
      action: Type.Literal("read"),
      target: Type.Optional(Type.String({ maxLength: 1_018 })),
      limit: collectionLimitParameter(),
      cursor: continuationCursor(),
    },
    { additionalProperties: false },
  ),
  Type.Object(
    {
      collection: Type.Literal("wiki"),
      action: Type.Literal("write"),
      target: Type.String({ maxLength: 1_018 }),
      content: Type.String({ maxLength: MAX_NOTE_BYTES }),
      revision: revisionPrecondition(),
    },
    { additionalProperties: false },
  ),
]);

type SchemaNode = Record<string, unknown>;
type VariantSchema = (typeof NOTES_VARIANTS.anyOf)[number];
type Variant = {
  readonly label: string;
  readonly collection: string;
  readonly actions: readonly string[];
  readonly schema: VariantSchema;
};

const NOTES_VARIANT_LIST: readonly Variant[] = NOTES_VARIANTS.anyOf.map((schema) => {
  const { action, collection: collectionField } = schema.properties;
  const collection = collectionField.const;
  const actions = "enum" in action ? action.enum : [action.const];
  return {
    label: actions.length === 1 ? `${collection} ${actions[0]}` : collection,
    collection,
    actions,
    schema,
  };
});

// The tool description owns which fields each call takes; field descriptions only say what a value means.
const FLAT_FIELD_DESCRIPTIONS: Readonly<Record<string, string>> = {
  path: "Store-relative Markdown path, from list or search.",
  prefix: "Store list path prefix; omit for the full inventory.",
  query: "Store search text.",
  limit: `Maximum results per page. Collections default to ${DEFAULT_COLLECTION_LIMIT}; Store search caps at ${MAX_SEARCH_RESULTS}.`,
  cursor: "nextCursor from the previous page of the same selection.",
  reference: "Provider reference from an earlier result.",
  content: "Full Markdown content; replaces the document.",
  revision: "null only to create; otherwise the revision from a prior read. Stale revisions fail.",
  edits: "Exact replacements; all must match uniquely or nothing is written.",
  append: "Text appended by a Store edit.",
  date: "Inbox date YYYY-MM-DD; omit for the earliest item.",
  kind: "note, or followup for an unchecked checkbox.",
  text: "Nonblank text, recorded under today's system-local date.",
  target:
    "Path relative to projects/ or wiki/, such as platform/roadmap.md. Wiki read also takes a folder, or omit it for the root.",
  selector: "YYYY-MM-DD, inclusive YYYY-MM-DD..YYYY-MM-DD range, or all; defaults to today.",
  order: "newest (default) or chronological.",
};

const LOOSEST_BOUND: Readonly<Record<string, (a: number, b: number) => number>> = {
  maxLength: Math.max,
  maximum: Math.max,
  maxItems: Math.max,
  minimum: Math.min,
};

function mergedField(name: string, uses: readonly SchemaNode[]): SchemaNode {
  const { "~optional": _optional, ...merged } = uses[0];
  for (const schema of uses.slice(1)) {
    for (const [keyword, loosest] of Object.entries(LOOSEST_BOUND)) {
      const value = schema[keyword];
      if (typeof value === "number" && typeof merged[keyword] === "number")
        merged[keyword] = loosest(merged[keyword], value);
    }
  }
  const description = FLAT_FIELD_DESCRIPTIONS[name];
  if (description === undefined) throw new Error(`notes field ${name} needs a description`);
  return { ...merged, description };
}

// Some providers, including Pi's Anthropic adapter, declare only top-level properties, so a
// union arrives as an empty object. Declare the variants' fields flat and check the variant at execution.
function flattenNotesVariants() {
  const fields = new Map<string, SchemaNode[]>();
  for (const variant of NOTES_VARIANT_LIST) {
    for (const [name, schema] of Object.entries(variant.schema.properties)) {
      if (name === "collection" || name === "action") continue;
      fields.set(name, [...(fields.get(name) ?? []), { ...(schema as TSchema) }]);
    }
  }
  return Type.Object(
    {
      collection: Type.Optional(
        Type.Enum(NOTES_COLLECTIONS, { type: "string", description: "Omit for Store." }),
      ),
      action: Type.Enum(NOTES_ACTIONS, {
        type: "string",
        description: "Supported actions depend on collection; see the tool description.",
      }),
      ...Object.fromEntries(
        [...fields].map(([name, uses]) => [name, Type.Optional(mergedField(name, uses))]),
      ),
    },
    { additionalProperties: false },
  );
}

/** Provider-visible argument schema. Execution checks the matching variant of `NOTES_VARIANTS`. */
export const NOTES_PARAMETERS = flattenNotesVariants();

function formatVariantError(error: ReturnType<typeof Errors>[number]): string | undefined {
  if (error.keyword === "boolean") return undefined;
  if (error.keyword === "required") return `missing ${error.params.requiredProperties.join(", ")}`;
  if (error.keyword === "additionalProperties")
    return `unsupported ${error.params.additionalProperties.join(", ")}`;
  return `${error.instancePath.slice(1) || "arguments"} ${error.message}`;
}

type ParsedNotesParams = Static<typeof NOTES_VARIANTS>;
type CollectionParams<Collection, Action> = Extract<
  ParsedNotesParams,
  { collection: Collection; action: Action }
>;

/** Reject arguments that the flat schema admits but the selected collection and action do not. */
function parseNotesParams(params: NotesParams): ParsedNotesParams {
  const collection = params.collection ?? "store";
  const variants = NOTES_VARIANT_LIST.filter((variant) => variant.collection === collection);
  const variant = variants.find((candidate) => candidate.actions.includes(params.action));
  if (variant === undefined) {
    const supported = variants.flatMap((candidate) => candidate.actions).join(", ");
    throw new Error(
      `notes ${collection} does not support action ${params.action}; use one of: ${supported}`,
    );
  }
  if (Check(variant.schema, params)) return params;
  const problems = Errors(variant.schema, params)
    .map(formatVariantError)
    .filter((problem) => problem !== undefined);
  throw new Error(`Invalid notes ${variant.label} arguments: ${problems.join("; ")}`);
}

export interface NotesParams {
  readonly collection?: (typeof NOTES_COLLECTIONS)[number];
  readonly action: (typeof NOTES_ACTIONS)[number];
  readonly kind?: InboxItemKind;
  readonly date?: string;
  readonly selector?: string;
  readonly order?: "newest" | "chronological";
  readonly cursor?: string;
  readonly target?: string;
  readonly text?: string;
  readonly path?: string;
  readonly prefix?: string;
  readonly query?: string;
  readonly limit?: number;
  readonly reference?: string;
  readonly content?: string;
  readonly revision?: string | null;
  readonly edits?: readonly ExactEdit[];
  readonly append?: string;
}

export interface NotesToolDetails {
  readonly action: NotesParams["action"];
  readonly collection?: (typeof NOTES_COLLECTIONS)[number];
  readonly path?: string;
  readonly revision?: string;
  readonly notes?: readonly unknown[];
  readonly results?: readonly unknown[];
  readonly items?: readonly unknown[];
  readonly nextCursor?: string;
  readonly truncated?: boolean;
}

type DocumentCollection = "projects" | "wiki";

export type { NotesProvider } from "./domain";

export interface NotesContractOptions {
  readonly now?: () => Date;
}

export const NOTES_DESCRIPTION = [
  "Read and maintain notes through the configured provider.",
  "Inbox holds unclassified captures. Projects hold active plans, owners, status, next actions, and linked tickets; completed outcomes go to Worklog.",
  "Wiki holds maintained knowledge; integrate updates instead of appending a session log. Worklog holds brief completed-work outcomes, not plans or session narrative.",
  "Calls, with optional fields in brackets:",
  "inbox read [date limit cursor] returns the earliest nonblank item, or pages one day's Notes and Follow-ups;",
  "inbox write kind text captures today's item without classifying it;",
  "projects list [limit cursor]; projects read target; projects write target content revision;",
  "wiki read [target limit cursor] lists a folder or reads a Markdown file; wiki write target content revision;",
  "worklog read [selector order limit cursor]; worklog record text appends today's bullet.",
  "Omit collection for Store, the catchall for orientation, search, and maintenance:",
  "index; list [prefix limit cursor]; read path; search query [limit]; resolve reference (if supported);",
  "write path content revision; edit path revision with edits, append, or both; delete path revision.",
  "Run Store index before the first Store action in a task, prefer collection actions for new writes, and use Store mutations only for bounded maintenance and migration.",
  "Reads are bounded and non-destructive. Mutations preserve unrelated content.",
].join(" ");

export function createNotesContract(
  source: NotesProvider | (() => NotesProvider),
  options: NotesContractOptions = {},
) {
  const now = options.now ?? (() => new Date());
  return defineToolContract({
    name: "notes",
    label: "Notes",
    description: NOTES_DESCRIPTION,
    parameters: NOTES_PARAMETERS,
    execute: (params: NotesParams, context) =>
      executeNotesAction(typeof source === "function" ? source() : source, params, context, now),
  });
}

async function executeNotesAction(
  provider: NotesProvider,
  input: NotesParams,
  context: DomainToolContext,
  now: () => Date,
): Promise<DomainToolResult<NotesToolDetails>> {
  const params = parseNotesParams(input);
  const { signal } = context;
  switch (params.collection) {
    case "inbox":
      return params.action === "read"
        ? inboxReadAction(provider, params, signal)
        : inboxWriteAction(provider, params, signal, now);
    case "projects":
      switch (params.action) {
        case "list":
          return projectsListAction(provider, params, signal);
        case "read":
          return projectsReadAction(provider, params, signal);
        case "write":
          return projectsWriteAction(provider, params, signal);
      }
    case "worklog":
      return params.action === "read"
        ? worklogReadAction(provider, params, signal, now)
        : worklogRecordAction(provider, params, signal, now);
    case "wiki":
      return params.action === "read"
        ? wikiReadAction(provider, params, signal)
        : wikiWriteAction(provider, params, signal);
    case "store":
    case undefined:
      return executeStoreAction(provider, params, signal);
  }
}

function executeStoreAction(
  provider: NotesProvider,
  params: Extract<ParsedNotesParams, { collection?: "store" }>,
  signal?: AbortSignal,
): Promise<DomainToolResult<NotesToolDetails>> {
  switch (params.action) {
    case "index":
      return indexAction(provider, params, signal);
    case "list":
      return listAction(provider, params, signal);
    case "read":
      return readAction(provider, params, signal);
    case "search":
      return searchAction(provider, params, signal);
    case "resolve":
      return resolveAction(provider, params, signal);
    case "write":
      return writeAction(provider, params, signal);
    case "edit":
      return editAction(provider, params, signal);
    case "delete":
      return deleteAction(provider, params, signal);
  }
}

async function inboxReadAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const exactDate = params.date === undefined ? undefined : requireIsoDate(params.date);
  if (exactDate !== undefined) return datedInboxRead(provider, params, exactDate, signal);
  return earliestInboxRead(provider, params, signal);
}

async function datedInboxRead(
  provider: NotesProvider,
  params: NotesParams,
  date: string,
  signal?: AbortSignal,
) {
  const cursor = decodeCursor(params.cursor, "inbox", date);
  const path = inboxPath(date);
  const note = await readOptionalDocument(provider, path, signal);
  const items = note === undefined ? [] : extractInboxItems(note.content, date, path);
  const envelope = page(items, params.limit ?? DEFAULT_COLLECTION_LIMIT, cursor.offset, (next) =>
    encodeCursor("inbox", date, next),
  );
  return inboxResult(params, envelope);
}

async function earliestInboxRead(
  provider: NotesProvider,
  params: NotesParams,
  signal?: AbortSignal,
) {
  const scope = "earliest";
  const cursor = decodeCursor(params.cursor, "inbox", scope);
  const paths = await canonicalPaths(
    provider,
    "inbox/",
    inboxDateFromPath,
    "chronological",
    signal,
  );
  let started = cursor.location === undefined;
  let scanned = 0;
  for (const path of paths) {
    if (!started) {
      started = path === cursor.location;
      if (!started) continue;
    }
    if (scanned === MAX_COLLECTION_DOCUMENTS_PER_READ) {
      return inboxResult(params, {
        items: [],
        nextCursor: encodeCursor("inbox", scope, 0, path),
      });
    }
    scanned += 1;
    const item = await earliestItemFromPath(provider, path, cursor, signal);
    if (item !== undefined) {
      return inboxResult(
        params,
        page([item], 1, 0, (next) => encodeCursor("inbox", scope, next, path)),
      );
    }
  }
  if (!started && cursor.location !== undefined) throw invalidCollectionCursor();
  return inboxResult(params, { items: [] });
}

async function earliestItemFromPath(
  provider: NotesProvider,
  path: string,
  cursor: { readonly location?: string; readonly offset: number },
  signal?: AbortSignal,
) {
  const date = inboxDateFromPath(path);
  if (date === undefined) return undefined;
  const note = await readOptionalDocument(provider, path, signal);
  if (note === undefined) return undefined;
  const items = extractInboxItems(note.content, date, path);
  return items[path === cursor.location ? cursor.offset : 0];
}

function inboxResult(
  params: NotesParams,
  envelope: { readonly items: readonly unknown[]; readonly nextCursor?: string },
) {
  return result(collectionText("Inbox", envelope), {
    action: params.action,
    collection: "inbox",
    items: envelope.items,
    nextCursor: envelope.nextCursor,
  });
}

async function inboxWriteAction(
  provider: NotesProvider,
  params: CollectionParams<"inbox", "write">,
  signal: AbortSignal | undefined,
  now: () => Date,
) {
  const { kind } = params;
  const text = requireItemText(params.text, "Inbox write");
  const date = localDate(now());
  const path = inboxPath(date);
  const current = await readOptionalDocument(provider, path, signal);
  const content = current
    ? appendSectionItem(current.content, kind === "followup" ? "Follow-ups" : "Notes", text)
    : newInboxNote(kind, text);
  assertNoteSize(content);
  const mutation = validateMutation(
    await provider.write({ path, content, expectedRevision: current?.revision ?? null }, signal),
    path,
  );
  return result(`Recorded Inbox ${kind} in ${path}`, {
    action: params.action,
    collection: "inbox",
    path,
    revision: mutation.revision,
  });
}

async function projectsListAction(
  provider: NotesProvider,
  params: NotesParams,
  signal?: AbortSignal,
) {
  const items = projectItems(await listComplete(provider, "projects/", signal));
  const scope = "all";
  const cursor = decodeCursor(params.cursor, "projects", scope);
  const offset =
    cursor.location === undefined
      ? cursor.offset
      : items.findIndex((item) => item.target === cursor.location);
  if (offset < 0) throw invalidCollectionCursor();
  const envelope = page(items, params.limit ?? DEFAULT_COLLECTION_LIMIT, offset, (next) =>
    encodeCursor("projects", scope, 0, items[next].target),
  );
  return result(collectionText("Projects", envelope), {
    action: params.action,
    collection: "projects",
    items: envelope.items,
    nextCursor: envelope.nextCursor,
  });
}

async function projectsReadAction(
  provider: NotesProvider,
  params: NotesParams,
  signal?: AbortSignal,
) {
  const target = projectTarget(params.target);
  return readDocumentAction(provider, params, target.path, signal, "projects");
}

async function projectsWriteAction(
  provider: NotesProvider,
  params: CollectionParams<"projects", "write">,
  signal?: AbortSignal,
) {
  const target = projectTarget(params.target);
  return writeDocumentAction(provider, params, target.path, signal, "projects");
}

async function worklogReadAction(
  provider: NotesProvider,
  params: NotesParams,
  signal: AbortSignal | undefined,
  now: () => Date,
) {
  const today = localDate(now());
  const selection = worklogSelection(params.selector, today);
  const order = params.order ?? "newest";
  const paths =
    selection.scope === today || /^\d{4}-\d{2}-\d{2}$/.test(selection.scope)
      ? [recordPath(selection.scope)]
      : await canonicalPaths(provider, "records/", recordDateFromPath, order, signal);
  const selectedPaths = paths.filter((path) => {
    const date = recordDateFromPath(path);
    return date !== undefined && selection.matches(date);
  });
  const scope = `${selection.scope}:${order}`;
  const cursor = decodeCursor(params.cursor, "worklog", scope);
  const envelope = await collectWorklogPage(
    provider,
    selectedPaths,
    cursor,
    scope,
    params.limit ?? DEFAULT_COLLECTION_LIMIT,
    signal,
  );
  return result(collectionText("Worklog", envelope), {
    action: params.action,
    collection: "worklog",
    items: envelope.items,
    nextCursor: envelope.nextCursor,
  });
}

async function collectWorklogPage(
  provider: NotesProvider,
  paths: readonly string[],
  cursor: { readonly location?: string; readonly offset: number },
  scope: string,
  limit: number,
  signal?: AbortSignal,
) {
  const items: WorklogItem[] = [];
  let itemBytes = 0;
  let nextCursor: string | undefined;
  let scanned = 0;
  let started = cursor.location === undefined;
  for (const path of paths) {
    if (!started) {
      started = path === cursor.location;
      if (!started) continue;
    }
    if (scanned === MAX_COLLECTION_DOCUMENTS_PER_READ) {
      nextCursor = encodeCursor("worklog", scope, 0, path);
      break;
    }
    scanned += 1;
    const pathItems = await worklogItemsFromPath(provider, path, signal);
    const start = path === cursor.location ? cursor.offset : 0;
    const batch = takeWorklogItems(
      pathItems,
      start,
      limit - items.length,
      MAX_COLLECTION_RESULT_BYTES - itemBytes,
    );
    items.push(...batch.items);
    itemBytes += batch.bytes;
    if (batch.nextIndex !== undefined) {
      nextCursor = encodeCursor("worklog", scope, batch.nextIndex, path);
      break;
    }
  }
  if (!started && cursor.location !== undefined) throw invalidCollectionCursor();
  return { items, ...(nextCursor === undefined ? {} : { nextCursor }) };
}

async function worklogItemsFromPath(
  provider: NotesProvider,
  path: string,
  signal?: AbortSignal,
): Promise<WorklogItem[]> {
  const date = recordDateFromPath(path);
  if (date === undefined) return [];
  const note = await readOptionalDocument(provider, path, signal);
  return note === undefined ? [] : extractWorklogItems(note.content, date, path);
}

function takeWorklogItems(
  values: readonly WorklogItem[],
  start: number,
  limit: number,
  byteLimit: number,
): { readonly items: WorklogItem[]; readonly bytes: number; readonly nextIndex?: number } {
  const items: WorklogItem[] = [];
  let bytes = 0;
  for (let index = start; index < values.length; index += 1) {
    const valueBytes = Buffer.byteLength(JSON.stringify(values[index]));
    if (valueBytes > MAX_COLLECTION_RESULT_BYTES) {
      throw new NotesProviderError({
        code: "resource-limit",
        message: "One Worklog item exceeds the result byte limit.",
      });
    }
    if (items.length === limit || bytes + valueBytes > byteLimit) {
      return { items, bytes, nextIndex: index };
    }
    items.push(values[index]);
    bytes += valueBytes;
  }
  return { items, bytes };
}

async function worklogRecordAction(
  provider: NotesProvider,
  params: CollectionParams<"worklog", "record">,
  signal: AbortSignal | undefined,
  now: () => Date,
) {
  const text = requireItemText(params.text, "Worklog record");
  const date = localDate(now());
  const path = recordPath(date);
  const current = await readOptionalDocument(provider, path, signal);
  const content = current
    ? appendSectionItem(current.content, "Worklog", text)
    : newWorklogRecord(date, text);
  assertNoteSize(content);
  const mutation = validateMutation(
    await provider.write({ path, content, expectedRevision: current?.revision ?? null }, signal),
    path,
  );
  return result(`Recorded Worklog item in ${path}`, {
    action: params.action,
    collection: "worklog",
    path,
    revision: mutation.revision,
  });
}

async function wikiReadAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const target = wikiTarget(params.target);
  if (target.kind === "file") {
    return readDocumentAction(provider, params, target.path, signal, "wiki");
  }
  const entries = await listComplete(provider, target.path, signal);
  const children = wikiChildren(entries, target.target);
  const scope = target.target || "/";
  const cursor = decodeCursor(params.cursor, "wiki", scope);
  const offset =
    cursor.location === undefined
      ? cursor.offset
      : children.findIndex((child) => wikiChildCursorKey(child) === cursor.location);
  if (offset < 0) throw invalidCollectionCursor();
  const envelope = page(children, params.limit ?? DEFAULT_COLLECTION_LIMIT, offset, (next) =>
    encodeCursor("wiki", scope, 0, wikiChildCursorKey(children[next])),
  );
  return result(collectionText("Wiki", envelope), {
    action: params.action,
    collection: "wiki",
    items: envelope.items,
    nextCursor: envelope.nextCursor,
  });
}

async function wikiWriteAction(
  provider: NotesProvider,
  params: CollectionParams<"wiki", "write">,
  signal?: AbortSignal,
) {
  const target = wikiTarget(params.target);
  if (target.kind !== "file") throw new Error("notes wiki write requires a Markdown file target");
  return writeDocumentAction(provider, params, target.path, signal, "wiki");
}

async function canonicalPaths(
  provider: NotesProvider,
  prefix: string,
  dateFromPath: (path: string) => string | undefined,
  order: "newest" | "chronological",
  signal?: AbortSignal,
): Promise<string[]> {
  const entries = await listComplete(provider, prefix, signal);
  const paths = entries
    .filter((entry) => dateFromPath(entry.path) !== undefined)
    .map((entry) => entry.path);
  paths.sort((left, right) => left.localeCompare(right));
  if (order === "newest") paths.reverse();
  return paths;
}

async function listComplete(provider: NotesProvider, prefix: string, signal?: AbortSignal) {
  const entries: NoteEntry[] = [];
  const paths = new Set<string>();
  let cursor: string | undefined;
  let pages = 0;
  do {
    pages += 1;
    if (pages > MAX_PROVIDER_LIST_PAGES) {
      throw new NotesProviderError({
        code: "resource-limit",
        message: `Collection inventory exceeds ${MAX_PROVIDER_LIST_PAGES} provider pages.`,
      });
    }
    const pageLimit = Math.min(1_000, MAX_NOTE_COUNT - entries.length);
    if (pageLimit === 0) {
      throw new NotesProviderError({
        code: "resource-limit",
        message: `Collection inventory exceeds ${MAX_NOTE_COUNT} notes.`,
      });
    }
    const listed = validateListResult(
      await provider.list(
        { prefix, limit: pageLimit, ...(cursor === undefined ? {} : { cursor }) },
        signal,
      ),
      pageLimit,
    );
    for (const entry of listed.entries) {
      if (paths.has(entry.path)) {
        throw providerContractError("Notes provider returned a duplicate paginated list entry.");
      }
      paths.add(entry.path);
      entries.push(entry);
    }
    if (listed.nextCursor !== undefined && listed.nextCursor === cursor) {
      throw providerContractError("Notes provider returned a non-advancing list cursor.");
    }
    cursor = listed.nextCursor;
  } while (cursor !== undefined);
  return entries;
}

async function readOptionalDocument(
  provider: NotesProvider,
  path: string,
  signal?: AbortSignal,
): Promise<NoteDocument | undefined> {
  try {
    return validateDocument(await provider.read(path, signal), path);
  } catch (cause) {
    if (cause instanceof NotesProviderError && cause.code === "not-found") return undefined;
    throw cause;
  }
}

function requireItemText(text: string, operation: string): string {
  if (text.trim() === "") throw new Error(`${operation} requires text`);
  return text;
}

function wikiChildCursorKey(child: { readonly kind: string; readonly target: string }): string {
  return `${child.kind}:${child.target}`;
}

function invalidCollectionCursor(): NotesProviderError {
  return new NotesProviderError({
    code: "invalid-path",
    message: "Notes continuation cursor no longer matches the collection inventory.",
  });
}

function collectionText(
  label: string,
  envelope: { readonly items: readonly unknown[]; readonly nextCursor?: string },
): string {
  return `${label} results:\n${JSON.stringify(envelope, null, 2)}`;
}

async function indexAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const index = validateIndex(await provider.index(signal));
  return result(index.text, { action: params.action, notes: index.entries });
}

async function listAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const prefix = params.prefix === undefined ? undefined : normalizePrefix(params.prefix);
  const limit = params.limit ?? MAX_DETAIL_ITEMS;
  const listed = validateListResult(
    await provider.list(
      { prefix, limit, ...(params.cursor === undefined ? {} : { cursor: params.cursor }) },
      signal,
    ),
    limit,
  );
  return result(formatList(listed.entries, prefix, listed.nextCursor), {
    action: params.action,
    notes: listed.entries,
    nextCursor: listed.nextCursor,
    ...(listed.nextCursor === undefined ? {} : { truncated: true }),
  });
}

async function readAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  return readDocumentAction(provider, params, requirePath(params), signal);
}

async function readDocumentAction(
  provider: NotesProvider,
  params: NotesParams,
  path: string,
  signal?: AbortSignal,
  collection?: DocumentCollection,
) {
  const note = await provider.read(path, signal);
  return documentResult(params, note, path, collection);
}

async function searchAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const query = requireSearchQuery(params);
  const limit = Math.min(params.limit ?? MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS);
  const candidates = validateSearchResults(await provider.search({ query, limit }, signal));
  const results = candidates.slice(0, limit);
  return result(formatSearch(results), {
    action: params.action,
    results,
    ...(candidates.length > limit ? { truncated: true } : {}),
  });
}

async function resolveAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  if (provider.resolve === undefined) {
    throw new NotesProviderError({
      code: "unsupported-reference",
      message: "The configured notes provider does not support references.",
    });
  }
  const note = await provider.resolve(requireReference(params), signal);
  return documentResult(params, note);
}

function documentResult(
  params: NotesParams,
  candidate: NoteDocument,
  expectedPath?: string,
  collection?: DocumentCollection,
) {
  const note = validateDocument(candidate, expectedPath);
  return result(formatDocument(note.path, note.revision, note.content), {
    action: params.action,
    ...(collection === undefined ? {} : { collection }),
    path: note.path,
    revision: note.revision,
  });
}

async function writeAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const path = requirePath(params);
  const { content, revision } = params;
  if (content === undefined) throw new Error("notes write requires content");
  if (revision === undefined)
    throw new Error("notes write requires revision; use null only when creating a note");
  return writeDocumentAction(provider, { content, revision }, path, signal);
}

async function writeDocumentAction(
  provider: NotesProvider,
  { content, revision }: { content: string; revision: string | null },
  path: string,
  signal?: AbortSignal,
  collection?: DocumentCollection,
) {
  assertNoteSize(content);
  if (revision !== null) validateRevision(revision, "request");
  const mutation = validateMutation(
    await provider.write({ path, content, expectedRevision: revision }, signal),
    path,
  );
  return result(`Wrote ${mutation.path}`, {
    action: "write",
    ...(collection === undefined ? {} : { collection }),
    path: mutation.path,
    revision: mutation.revision,
  });
}

async function editAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const notePath = requirePath(params);
  if ((!params.edits || params.edits.length === 0) && params.append === undefined) {
    throw new Error("notes edit requires edits or append");
  }
  const revision = requireExistingRevision(params);
  const note = validateDocument(await provider.read(notePath, signal), notePath);
  if (note.revision !== revision) throw conflict(notePath);
  const mutation = validateMutation(
    await provider.write(
      {
        path: notePath,
        content: applyExactEdits(note.content, params.edits ?? [], params.append),
        expectedRevision: revision,
      },
      signal,
    ),
    notePath,
  );
  return result(`Edited ${mutation.path}`, {
    action: params.action,
    path: mutation.path,
    revision: mutation.revision,
  });
}

async function deleteAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const notePath = requirePath(params);
  const mutation = validateMutation(
    await provider.delete(
      { path: notePath, expectedRevision: requireExistingRevision(params) },
      signal,
    ),
    notePath,
  );
  return result(`Deleted ${mutation.path}`, { action: params.action, path: mutation.path });
}

export function applyExactEdits(
  original: string,
  edits: readonly ExactEdit[],
  append?: string,
): string {
  assertNoteSize(original);
  const payloadBytes = edits.reduce(
    (total, edit) => total + Buffer.byteLength(edit.oldText) + Buffer.byteLength(edit.newText),
    Buffer.byteLength(append ?? ""),
  );
  if (payloadBytes > MAX_NOTE_BYTES) throw noteSizeError("Exact-edit payload");
  let next = original;
  let nextBytes = Buffer.byteLength(original);
  for (const edit of edits) {
    if (edit.oldText.length === 0) {
      throw new NotesProviderError({
        code: "missing-edit",
        message: "Exact edit text must not be empty.",
      });
    }
    const first = next.indexOf(edit.oldText);
    if (first < 0) {
      throw new NotesProviderError({
        code: "missing-edit",
        message: "Exact edit text was not found.",
      });
    }
    const second = next.indexOf(edit.oldText, first + 1);
    if (second >= 0) {
      throw new NotesProviderError({
        code: "ambiguous-edit",
        message: "Exact edit text matched more than once.",
      });
    }
    const replacementBytes =
      nextBytes - Buffer.byteLength(edit.oldText) + Buffer.byteLength(edit.newText);
    if (replacementBytes > MAX_NOTE_BYTES) throw noteSizeError("Edited note");
    next = `${next.slice(0, first)}${edit.newText}${next.slice(first + edit.oldText.length)}`;
    nextBytes = replacementBytes;
  }
  if (append === undefined) return next;
  if (nextBytes + Buffer.byteLength(append) > MAX_NOTE_BYTES) throw noteSizeError("Edited note");
  return next + append;
}

function requirePath(params: NotesParams): string {
  if (!params.path) throw new Error(`notes ${params.action} requires path`);
  return normalizeStorePath(params.path, true, true);
}

function normalizePrefix(prefix: string): string {
  const stripped = (prefix.startsWith("@") ? prefix.slice(1) : prefix).replaceAll("\\", "/");
  if (stripped.startsWith("@")) {
    throw new NotesProviderError({ code: "invalid-path", message: `Invalid note path: ${prefix}` });
  }
  if (stripped === "" || stripped === "." || stripped === "./") return "";
  return normalizeStorePath(prefix, false, true);
}

function normalizeStorePath(
  input: string,
  requireMarkdown: boolean,
  allowReferencePrefix = false,
): string {
  const stripped = (
    allowReferencePrefix && input.startsWith("@") ? input.slice(1) : input
  ).replaceAll("\\", "/");
  if (isInvalidStorePath(stripped)) {
    throw new NotesProviderError({ code: "invalid-path", message: `Invalid note path: ${input}` });
  }
  const rawSegments = stripped.split("/");
  const normalized = normalizePosixPath(stripped);
  if (escapesStore(rawSegments, normalized)) {
    throw new NotesProviderError({
      code: "path-escape",
      message: `Note path escapes the store: ${input}`,
    });
  }
  if (requireMarkdown && !isMarkdownPath(stripped, normalized)) {
    throw new NotesProviderError({
      code: "not-a-note",
      message: `Note path must end in .md: ${input}`,
    });
  }
  return stripped.endsWith("/") && !normalized.endsWith("/") ? `${normalized}/` : normalized;
}

function isInvalidStorePath(input: string): boolean {
  return (
    input.length === 0 ||
    input.length > 1_024 ||
    pathIsAbsolute(input) ||
    input.startsWith("@") ||
    input.includes(":") ||
    /[\x00-\x1f\x7f]/.test(input)
  );
}

function escapesStore(rawSegments: readonly string[], normalized: string): boolean {
  return (
    rawSegments.includes("..") ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.split("/").some((segment) => segment.startsWith("."))
  );
}

function isMarkdownPath(input: string, normalized: string): boolean {
  return !input.endsWith("/") && normalized.toLocaleLowerCase().endsWith(".md");
}

function pathIsAbsolute(input: string): boolean {
  return input.startsWith("/") || /^[A-Za-z]:\//.test(input);
}

function normalizePosixPath(input: string): string {
  const output: string[] = [];
  for (const segment of input.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") output.pop();
    else output.push(segment);
  }
  return output.join("/");
}

function requireSearchQuery(params: NotesParams): string {
  if (!params.query || params.query.trim().length === 0) {
    throw new Error("notes search requires query");
  }
  if (params.query.length > MAX_SEARCH_QUERY_LENGTH) {
    throw new NotesProviderError({
      code: "resource-limit",
      message: `Notes search query exceeds ${MAX_SEARCH_QUERY_LENGTH} characters.`,
    });
  }
  return params.query;
}

function requireReference(params: NotesParams): string {
  if (!params.reference) throw new Error("notes resolve requires reference");
  if (params.reference.length > 256 || /[\x00-\x1f\x7f]/.test(params.reference)) {
    throw new NotesProviderError({ code: "invalid-path", message: "Invalid note reference." });
  }
  return params.reference;
}

function assertNoteSize(content: string): void {
  if (Buffer.byteLength(content) > MAX_NOTE_BYTES) throw noteSizeError("Note content");
}

function noteSizeError(subject: string): NotesProviderError {
  return new NotesProviderError({
    code: "resource-limit",
    message: `${subject} exceeds ${MAX_NOTE_BYTES} bytes.`,
  });
}

function validateDocument(note: NoteDocument, expectedPath?: string): NoteDocument {
  if (
    !isRecord(note) ||
    typeof note.path !== "string" ||
    typeof note.content !== "string" ||
    typeof note.revision !== "string"
  ) {
    throw providerContractError("Notes provider returned an invalid document.");
  }
  const path = normalizeStorePath(note.path, true);
  if (path !== note.path) {
    throw providerContractError("Notes provider returned a noncanonical document path.");
  }
  if (expectedPath !== undefined && path !== expectedPath) {
    throw providerContractError("Notes provider returned a document for the wrong path.");
  }
  validateRevision(note.revision);
  assertNoteSize(note.content);
  const metadata = validateOptionalMetadata(note);
  return { path, content: note.content, revision: note.revision, ...metadata };
}

function validateIndex(index: NotesIndex): NotesIndex {
  if (!isRecord(index) || typeof index.text !== "string") {
    throw providerContractError("Notes provider returned an invalid index.");
  }
  if (Buffer.byteLength(index.text) > MAX_INDEX_BYTES) {
    throw providerContractError("Notes provider returned an oversized index.");
  }
  if (
    index.entries !== undefined &&
    (!Array.isArray(index.entries) || index.entries.length > MAX_INDEX_ENTRIES)
  ) {
    throw providerContractError("Notes provider returned too many index entries.");
  }
  const entries = index.entries === undefined ? undefined : validateEntries(index.entries);
  return { text: index.text, ...(entries === undefined ? {} : { entries }) };
}

function validateListResult(result: unknown, limit: number): NotesListResult {
  const page = Array.isArray(result) ? { entries: result } : result;
  if (!isRecord(page) || !Array.isArray(page.entries)) {
    throw providerContractError("Notes provider returned an invalid list result.");
  }
  if (page.entries.length > limit) {
    throw providerContractError("Notes provider returned more list entries than requested.");
  }
  const entries = validateEntries(page.entries);
  const nextCursor = validateOptionalText(page.nextCursor, MAX_LIST_CURSOR_LENGTH, "list cursor");
  if (nextCursor === "" || (nextCursor !== undefined && entries.length === 0)) {
    throw providerContractError("Notes provider returned a non-advancing list cursor.");
  }
  return { entries, ...(nextCursor === undefined ? {} : { nextCursor }) };
}

function validateEntries(entries: readonly unknown[]): readonly NoteEntry[] {
  const paths = new Set<string>();
  return entries.map((entry) => {
    if (!isRecord(entry) || typeof entry.path !== "string") {
      throw providerContractError("Notes provider returned an invalid note entry.");
    }
    const path = normalizeStorePath(entry.path, true);
    if (path !== entry.path || paths.has(path)) {
      throw providerContractError(
        "Notes provider returned duplicate or noncanonical note entries.",
      );
    }
    paths.add(path);
    if (entry.revision !== undefined) {
      if (typeof entry.revision !== "string") {
        throw providerContractError("Notes provider returned an invalid revision.");
      }
      validateRevision(entry.revision);
    }
    const metadata = validateOptionalMetadata(entry);
    return {
      path,
      ...(entry.revision === undefined ? {} : { revision: entry.revision }),
      ...metadata,
    };
  });
}

function validateSearchResults(results: readonly NoteSearchResult[]): readonly NoteSearchResult[] {
  if (!Array.isArray(results) || results.length > MAX_SEARCH_RESULTS) {
    throw providerContractError("Notes provider returned too many search results.");
  }
  return results.map(validateSearchResult);
}

function validateSearchResult(searchResult: NoteSearchResult): NoteSearchResult {
  if (!isRecord(searchResult) || typeof searchResult.path !== "string") {
    throw providerContractError("Notes provider returned an invalid search result.");
  }
  const path = normalizeStorePath(searchResult.path, true);
  if (path !== searchResult.path) {
    throw providerContractError("Notes provider returned a noncanonical search-result path.");
  }
  const revision = validateOptionalRevision(searchResult.revision);
  const metadata = validateOptionalMetadata(searchResult);
  const title = validateOptionalText(searchResult.title, 256, "search title");
  const snippet = validateOptionalText(searchResult.snippet, 2_048, "search snippet", true);
  const score = validateOptionalScore(searchResult.score);
  return {
    path,
    ...(revision === undefined ? {} : { revision }),
    ...metadata,
    ...(title === undefined ? {} : { title }),
    ...(snippet === undefined ? {} : { snippet }),
    ...(score === undefined ? {} : { score }),
  };
}

function validateOptionalRevision(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw providerContractError("Notes provider returned an invalid revision.");
  }
  validateRevision(value);
  return value;
}

function validateOptionalText(
  value: unknown,
  limit: number,
  label: string,
  byteLimit = false,
): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw providerContractError(`Notes provider returned an invalid ${label}.`);
  }
  const length = byteLimit ? Buffer.byteLength(value) : value.length;
  if (length > limit) throw providerContractError(`Notes provider returned an oversized ${label}.`);
  return value;
}

function validateOptionalScore(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw providerContractError("Notes provider returned an invalid search score.");
  }
  return value;
}

function validateMutation(
  mutation: NotesMutationResult,
  expectedPath: string,
): NotesMutationResult {
  if (!isRecord(mutation) || typeof mutation.path !== "string") {
    throw providerContractError("Notes provider returned an invalid mutation result.");
  }
  const path = normalizeStorePath(mutation.path, true);
  if (path !== mutation.path) {
    throw providerContractError("Notes provider returned a noncanonical mutation path.");
  }
  if (path !== expectedPath) {
    throw providerContractError("Notes provider returned a mutation for the wrong path.");
  }
  if (mutation.revision !== undefined) {
    if (typeof mutation.revision !== "string") {
      throw providerContractError("Notes provider returned an invalid revision.");
    }
    validateRevision(mutation.revision);
  }
  return {
    path,
    ...(mutation.revision === undefined ? {} : { revision: mutation.revision }),
  };
}

function validateOptionalMetadata(
  entry: Record<string, unknown>,
): Pick<NoteEntry, "size" | "modifiedAt"> {
  if (
    entry.size !== undefined &&
    (typeof entry.size !== "number" || !Number.isSafeInteger(entry.size) || entry.size < 0)
  ) {
    throw providerContractError("Notes provider returned an invalid note size.");
  }
  if (
    entry.modifiedAt !== undefined &&
    (typeof entry.modifiedAt !== "number" || !Number.isFinite(entry.modifiedAt))
  ) {
    throw providerContractError("Notes provider returned an invalid modification time.");
  }
  return {
    ...(entry.size === undefined ? {} : { size: entry.size }),
    ...(entry.modifiedAt === undefined ? {} : { modifiedAt: entry.modifiedAt }),
  };
}

function validateRevision(revision: string, source: "provider" | "request" = "provider"): void {
  if (
    revision.length === 0 ||
    revision.length > MAX_REVISION_LENGTH ||
    /[\x00-\x1f\x7f]/.test(revision)
  ) {
    throw new NotesProviderError({
      code: source === "provider" ? "invalid-provider" : "invalid-revision",
      message: "Invalid note revision.",
    });
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function providerContractError(message: string): NotesProviderError {
  return new NotesProviderError({ code: "invalid-provider", message });
}

function requireExistingRevision(params: NotesParams): string {
  if (typeof params.revision !== "string") {
    throw new Error(`notes ${params.action} requires the revision returned by read`);
  }
  validateRevision(params.revision, "request");
  return params.revision;
}

function conflict(notePath: string): NotesProviderError {
  return new NotesProviderError({
    code: "conflict",
    message: `Note changed since it was read: ${notePath}`,
  });
}

function result(text: string, details: NotesToolDetails) {
  return {
    content: [{ type: "text" as const, text }],
    details,
  };
}

function formatDocument(path: string, revision: string, content: string): string {
  return `[Note path=${JSON.stringify(path)} revision=${JSON.stringify(revision)}]\n${content}`;
}

function formatList(notes: readonly NoteEntry[], prefix?: string, nextCursor?: string): string {
  const header = `Found ${notes.length} note(s)${prefix ? ` under ${prefix}` : ""}:`;
  return [
    header,
    ...notes.map((note) => `- ${note.path}${note.size === undefined ? "" : ` (${note.size}B)`}`),
    ...(nextCursor === undefined ? [] : [`Continuation cursor: ${nextCursor}`]),
  ].join("\n");
}

function formatSearch(results: readonly NoteSearchResult[]): string {
  if (results.length === 0) return "No matching notes.";
  return results
    .map((searchResult, index) => {
      const title = searchResult.title ? ` — ${searchResult.title}` : "";
      const snippet = searchResult.snippet ? `\n  ${searchResult.snippet}` : "";
      return `${index + 1}. ${searchResult.path}${title}${snippet}`;
    })
    .join("\n");
}
