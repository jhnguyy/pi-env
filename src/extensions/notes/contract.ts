import { Type } from "typebox";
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
  folderChildren,
  inboxDateFromPath,
  inboxPath,
  localDate,
  NEW_INBOX_NOTE,
  newWorklogRecord,
  page,
  recordDateFromPath,
  recordPath,
  type InboxItemKind,
} from "./collection-policy";
import {
  MAX_APPEND_LENGTH,
  MAX_EDIT_ITEMS,
  MAX_EDIT_TEXT_LENGTH,
  MAX_LIST_CURSOR_LENGTH,
  MAX_NOTE_BYTES,
  MAX_NOTE_COUNT,
  MAX_REVISION_LENGTH,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_RESULTS,
  NotesProviderError,
  isNotesProviderError,
  type ExactEdit,
  type NoteDocument,
  type NoteEntry,
  type NoteSearchResult,
  type NotesListResult,
  type NotesMutationResult,
  type NotesProvider,
} from "../../packages/notes/domain";

const MAX_COLLECTION_DOCUMENTS_PER_READ = 32;
const MAX_PROVIDER_LIST_PAGES = 100;
// An item read returns at least one item per page, so an item must fit in a page with room to spare.
const MAX_ITEM_BYTES = MAX_COLLECTION_RESULT_BYTES / 4;
const ITEM_PREVIEW_LENGTH = 1_000;
// File pages stay under the Pi adapter's 2,000-line and 50 KB output limits.
const FILE_PAGE_LINES = 1_000;
const FILE_PAGE_BYTES = MAX_COLLECTION_RESULT_BYTES;
export const NOTES_ACTIONS = ["read", "write", "edit", "append", "delete", "search"] as const;
type NotesAction = (typeof NOTES_ACTIONS)[number];

export const NOTES_PARAMETERS = Type.Object(
  {
    action: Type.Enum(NOTES_ACTIONS, { type: "string" }),
    path: Type.Optional(
      Type.String({
        maxLength: 1_024,
        description: "A file such as wiki/topic.md, or a folder such as projects.",
      }),
    ),
    text: Type.Optional(Type.String({ maxLength: MAX_APPEND_LENGTH })),
    kind: Type.Optional(
      Type.Enum(["note", "followup"], {
        type: "string",
        description: "Inbox item kind; defaults to note.",
      }),
    ),
    content: Type.Optional(Type.String({ maxLength: MAX_NOTE_BYTES })),
    revision: Type.Optional(
      Type.Union([Type.String({ maxLength: MAX_REVISION_LENGTH }), Type.Null()], {
        description: "From the latest read; null creates a new file.",
      }),
    ),
    edits: Type.Optional(
      Type.Array(
        Type.Object({
          oldText: Type.String({ maxLength: MAX_EDIT_TEXT_LENGTH }),
          newText: Type.String({ maxLength: MAX_EDIT_TEXT_LENGTH }),
        }),
        { maxItems: MAX_EDIT_ITEMS, description: "Each oldText must match exactly once." },
      ),
    ),
    query: Type.Optional(Type.String({ maxLength: MAX_SEARCH_QUERY_LENGTH })),
    cursor: Type.Optional(Type.String({ maxLength: MAX_LIST_CURSOR_LENGTH })),
    limit: Type.Optional(Type.Integer({ minimum: 1, maximum: MAX_COLLECTION_LIMIT })),
  },
  { additionalProperties: false },
);

export const NOTES_DESCRIPTION = [
  "Your notes, as Markdown files addressed by path: inbox/ unsorted captures, projects/ active plans, wiki/ maintained knowledge, records/ the worklog of completed outcomes.",
  "read: omit path for the top level; a folder lists its contents; a file returns its content and revision, in pages when long.",
  "Reading inbox returns captured items oldest first; reading records, records/YYYY, or records/YYYY/MM returns worklog items newest first. Add a trailing slash to list their files instead.",
  "append: add text to the end of a file. Appending to inbox (kind note or followup) or records adds a dated item for today.",
  "write, edit, delete: pass the revision from read, or null to create a file with write.",
  "search: find notes by query.",
].join("\n");

const ACTION_FIELDS: Readonly<
  Record<
    NotesAction,
    { readonly required: readonly string[]; readonly optional: readonly string[] }
  >
> = {
  read: { required: [], optional: ["path", "cursor", "limit"] },
  write: { required: ["path", "content", "revision"], optional: [] },
  edit: { required: ["path", "revision", "edits"], optional: [] },
  append: { required: ["path", "text"], optional: ["kind"] },
  delete: { required: ["path", "revision"], optional: [] },
  search: { required: ["query"], optional: ["limit"] },
};

export interface NotesParams {
  readonly action: NotesAction;
  readonly path?: string;
  readonly text?: string;
  readonly kind?: InboxItemKind;
  readonly content?: string;
  readonly revision?: string | null;
  readonly edits?: readonly ExactEdit[];
  readonly query?: string;
  readonly cursor?: string;
  readonly limit?: number;
}

export interface NotesToolDetails {
  readonly action: NotesAction;
  readonly path?: string;
  readonly revision?: string;
  readonly items?: readonly unknown[];
  readonly results?: readonly unknown[];
  readonly nextCursor?: string;
  readonly truncated?: boolean;
}

export type { NotesProvider } from "../../packages/notes/domain";

export interface NotesContractOptions {
  readonly now?: () => Date;
}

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

/** Reject fields the schema admits but the selected action does not use, before provider IO. */
function checkActionFields(params: NotesParams): void {
  const fields = ACTION_FIELDS[params.action];
  const given = Object.keys(params).filter(
    (name) => name !== "action" && params[name as keyof NotesParams] !== undefined,
  );
  const missing = fields.required.filter((name) => !given.includes(name));
  if (missing.length > 0) throw new Error(`notes ${params.action} requires ${missing.join(", ")}`);
  const allowed = new Set([...fields.required, ...fields.optional]);
  const unsupported = given.filter((name) => !allowed.has(name));
  if (unsupported.length > 0) {
    throw new Error(`notes ${params.action} does not take ${unsupported.join(", ")}`);
  }
}

async function executeNotesAction(
  provider: NotesProvider,
  params: NotesParams,
  context: DomainToolContext,
  now: () => Date,
): Promise<DomainToolResult<NotesToolDetails>> {
  checkActionFields(params);
  const { signal } = context;
  switch (params.action) {
    case "read":
      return readAction(provider, params, signal);
    case "write":
      return writeAction(provider, params, signal);
    case "edit":
      return editAction(provider, params, signal);
    case "append":
      return appendAction(provider, params, signal, now);
    case "delete":
      return deleteAction(provider, params, signal);
    case "search":
      return searchAction(provider, params, signal);
  }
}

type ReadTarget =
  | { readonly kind: "file"; readonly path: string }
  | { readonly kind: "inbox" }
  | { readonly kind: "records"; readonly scope: string }
  | { readonly kind: "folder"; readonly path: string };

const RECORDS_VIEW = /^records(?:\/\d{4}(?:\/\d{2})?)?$/;

function readTarget(input: string | undefined): ReadTarget {
  const trimmed = (input ?? "").replaceAll("\\", "/");
  if (["", ".", "/", "./"].includes(trimmed)) return { kind: "folder", path: "" };
  const normalized = normalizeStorePath(trimmed, false, true).replace(/\/+$/, "");
  if (!trimmed.endsWith("/") && isMarkdownPath(trimmed, normalized)) {
    return { kind: "file", path: normalized };
  }
  // A trailing slash, as in the paths folder listings return, lists files instead of items.
  if (!trimmed.endsWith("/")) {
    if (normalized === "inbox") return { kind: "inbox" };
    if (RECORDS_VIEW.test(normalized)) return { kind: "records", scope: normalized };
  }
  return { kind: "folder", path: normalized };
}

async function readAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const target = readTarget(params.path);
  const limit = params.limit ?? DEFAULT_COLLECTION_LIMIT;
  switch (target.kind) {
    case "file":
      if (params.limit !== undefined) throw new Error("notes read takes limit only for folders");
      return fileAction(provider, target.path, params.cursor, signal);
    case "inbox": {
      const paths = await datedPaths(provider, "inbox/", inboxDateFromPath, signal);
      return itemsResult(
        "Inbox items",
        "inbox",
        await collectItemsPage(provider, paths, "inbox", "inbox", params.cursor, limit, signal),
      );
    }
    case "records": {
      const paths = await datedPaths(provider, `${target.scope}/`, recordDateFromPath, signal);
      paths.reverse();
      return itemsResult(
        "Worklog items",
        target.scope,
        await collectItemsPage(
          provider,
          paths,
          "records",
          target.scope,
          params.cursor,
          limit,
          signal,
        ),
      );
    }
    case "folder":
      return folderAction(provider, target.path, params.cursor, limit, signal);
  }
}

async function fileAction(
  provider: NotesProvider,
  path: string,
  cursorText: string | undefined,
  signal?: AbortSignal,
) {
  const note = validateDocument(await provider.read(path, signal), path);
  const cursor = decodeCursor(cursorText, "file", path);
  if (cursor.revision !== undefined && cursor.revision !== note.revision) {
    throw new NotesProviderError({
      code: "conflict",
      message: `${path} changed since the previous page; read it again from the start.`,
    });
  }
  if (cursor.offset > note.content.length) throw invalidCollectionCursor();
  const end = filePageEnd(note.content, cursor.offset);
  const nextCursor =
    end < note.content.length
      ? encodeCursor("file", path, end, undefined, note.revision)
      : undefined;
  const header = `[Note path=${JSON.stringify(path)} revision=${JSON.stringify(note.revision)}]`;
  const lines =
    cursor.offset === 0 && nextCursor === undefined
      ? []
      : [
          `Lines ${lineAt(note.content, cursor.offset)}–${lineAt(note.content, Math.max(cursor.offset, end - 1))} of ${lineAt(note.content, note.content.length)}`,
        ];
  return result(
    [header, ...lines, ...continuation(nextCursor), note.content.slice(cursor.offset, end)].join(
      "\n",
    ),
    { action: "read", path, revision: note.revision, nextCursor },
  );
}

/** End a file page on a line boundary within the page budgets, splitting only an oversized line. */
function filePageEnd(content: string, start: number): number {
  let end = start;
  let bytes = 0;
  for (let lines = 0; end < content.length && lines < FILE_PAGE_LINES; lines += 1) {
    const newline = content.indexOf("\n", end);
    const lineEnd = newline < 0 ? content.length : newline + 1;
    const lineBytes = Buffer.byteLength(content.slice(end, lineEnd));
    if (bytes + lineBytes > FILE_PAGE_BYTES) {
      return lines > 0 ? end : splitLine(content, end, lineEnd);
    }
    bytes += lineBytes;
    end = lineEnd;
  }
  return end;
}

function splitLine(content: string, start: number, lineEnd: number): number {
  let end = start;
  let bytes = 0;
  for (const character of content.slice(start, lineEnd)) {
    bytes += Buffer.byteLength(character);
    if (bytes > FILE_PAGE_BYTES) break;
    end += character.length;
  }
  return end;
}

function lineAt(content: string, offset: number): number {
  let line = 1;
  for (
    let index = content.indexOf("\n");
    index >= 0 && index < offset;
    index = content.indexOf("\n", index + 1)
  ) {
    line += 1;
  }
  return line;
}

async function folderAction(
  provider: NotesProvider,
  folder: string,
  cursorText: string | undefined,
  limit: number,
  signal?: AbortSignal,
) {
  const children = folderChildren(
    await listComplete(provider, folder ? `${folder}/` : "", signal),
    folder,
  );
  const cursor = decodeCursor(cursorText, "folder", folder);
  const offset =
    cursor.location === undefined
      ? cursor.offset
      : children.findIndex((child) => child.path === cursor.location);
  if (offset < 0) throw invalidCollectionCursor();
  const envelope = page(children, limit, offset, (next) =>
    encodeCursor("folder", folder, 0, children[next].path),
  );
  const lines = envelope.items.map((child) =>
    child.kind === "folder"
      ? `- ${child.path} (${child.notes} notes)`
      : `- ${child.path}${child.size === undefined ? "" : ` (${child.size}B)`}`,
  );
  const header = `${folder || "Top level"}: ${children.length} entries`;
  return result([header, ...continuation(envelope.nextCursor), ...lines].join("\n"), {
    action: "read",
    ...(folder ? { path: folder } : {}),
    items: envelope.items,
    nextCursor: envelope.nextCursor,
  });
}

function itemsResult(
  label: string,
  path: string,
  envelope: { readonly items: readonly unknown[]; readonly nextCursor?: string },
) {
  return result(
    // Keep the cursor ahead of the items, and one item per line, so output truncation cannot hide it.
    [
      `${label}: ${envelope.items.length}`,
      ...continuation(envelope.nextCursor),
      ...envelope.items.map((item) => JSON.stringify(item)),
    ].join("\n"),
    { action: "read", path, items: envelope.items, nextCursor: envelope.nextCursor },
  );
}

function continuation(nextCursor: string | undefined): string[] {
  return nextCursor === undefined ? [] : [`More results: pass cursor ${nextCursor}`];
}

async function datedPaths(
  provider: NotesProvider,
  prefix: string,
  dateFromPath: (path: string) => string | undefined,
  signal?: AbortSignal,
): Promise<string[]> {
  return (await listComplete(provider, prefix, signal))
    .map((entry) => entry.path)
    .filter((path) => dateFromPath(path) !== undefined)
    .sort((left, right) => left.localeCompare(right));
}

async function collectItemsPage(
  provider: NotesProvider,
  paths: readonly string[],
  collection: "inbox" | "records",
  scope: string,
  cursorText: string | undefined,
  limit: number,
  signal?: AbortSignal,
) {
  const cursor = decodeCursor(cursorText, collection, scope);
  const items: unknown[] = [];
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
      nextCursor = encodeCursor(collection, scope, 0, path);
      break;
    }
    scanned += 1;
    const document = await itemsFromPath(provider, collection, path, signal);
    const resuming = path === cursor.location;
    // Resuming inside a document that changed would skip or repeat items.
    if (resuming && cursor.revision !== undefined && cursor.revision !== document.revision) {
      throw new NotesProviderError({
        code: "conflict",
        message: `${path} changed since the previous page; read ${scope} again from the start.`,
      });
    }
    const batch = takeItems(
      document.items,
      resuming ? cursor.offset : 0,
      limit - items.length,
      MAX_COLLECTION_RESULT_BYTES - itemBytes,
    );
    items.push(...batch.items);
    itemBytes += batch.bytes;
    if (batch.nextIndex !== undefined) {
      nextCursor = encodeCursor(collection, scope, batch.nextIndex, path, document.revision);
      break;
    }
  }
  if (!started && cursor.location !== undefined) throw invalidCollectionCursor();
  return { items, ...(nextCursor === undefined ? {} : { nextCursor }) };
}

async function itemsFromPath(
  provider: NotesProvider,
  collection: "inbox" | "records",
  path: string,
  signal?: AbortSignal,
): Promise<{ readonly items: readonly NoteItem[]; readonly revision?: string }> {
  const date = collection === "inbox" ? inboxDateFromPath(path) : recordDateFromPath(path);
  if (date === undefined) return { items: [] };
  const note = await readOptionalDocument(provider, path, signal);
  if (note === undefined) return { items: [] };
  const items =
    collection === "inbox"
      ? extractInboxItems(note.content, date, path)
      : extractWorklogItems(note.content, date, path);
  return { items, revision: note.revision };
}

type NoteItem = { readonly text: string; readonly nestedDetails: readonly string[] };

/** Shorten an item too large for one page; its sourcePath leads to the full text. */
function itemPreview(item: NoteItem): NoteItem & { readonly truncated: true } {
  const text =
    item.text.length > ITEM_PREVIEW_LENGTH
      ? `${item.text.slice(0, ITEM_PREVIEW_LENGTH)}…`
      : item.text;
  return { ...item, text, nestedDetails: [], truncated: true };
}

function takeItems(
  values: readonly NoteItem[],
  start: number,
  limit: number,
  byteLimit: number,
): { readonly items: NoteItem[]; readonly bytes: number; readonly nextIndex?: number } {
  const items: NoteItem[] = [];
  let bytes = 0;
  for (let index = start; index < values.length; index += 1) {
    let value = values[index];
    let valueBytes = Buffer.byteLength(JSON.stringify(value));
    if (valueBytes > MAX_ITEM_BYTES) {
      value = itemPreview(value);
      valueBytes = Buffer.byteLength(JSON.stringify(value));
    }
    if (items.length === limit || bytes + valueBytes > byteLimit) {
      return { items, bytes, nextIndex: index };
    }
    items.push(value);
    bytes += valueBytes;
  }
  return { items, bytes };
}

async function appendAction(
  provider: NotesProvider,
  params: NotesParams,
  signal: AbortSignal | undefined,
  now: () => Date,
) {
  const text = params.text ?? "";
  if (text.trim() === "") throw new Error("notes append requires nonblank text");
  const plan = appendPlan(params, text, localDate(now()));
  const { path } = plan;
  const current = await readOptionalDocument(provider, path, signal);
  const content = plan.apply(current?.content);
  assertNoteSize(content);
  const mutation = validateMutation(
    await provider.write({ path, content, expectedRevision: current?.revision ?? null }, signal),
    path,
  );
  return result(`Appended to ${path}`, {
    action: "append",
    path,
    revision: mutation.revision,
  });
}

interface AppendPlan {
  readonly path: string;
  /** Return the content to save, or throw before the write if the result is unusable. */
  readonly apply: (current: string | undefined) => string;
}

function appendPlan(params: NotesParams, text: string, date: string): AppendPlan {
  const target = (params.path ?? "").replaceAll("\\", "/").replace(/\/+$/, "");
  if (params.kind !== undefined && target !== "inbox") {
    throw new Error("notes append takes kind only for inbox");
  }
  if (target === "records") {
    const path = recordPath(date);
    return datedAppend(target, path, {
      base: newWorklogRecord(date),
      heading: "Worklog",
      items: (content) => extractWorklogItems(content, date, path),
      text,
    });
  }
  if (target === "inbox") {
    const followup = params.kind === "followup";
    const path = inboxPath(date);
    return datedAppend(target, path, {
      base: NEW_INBOX_NOTE,
      heading: followup ? "Follow-ups" : "Notes",
      items: (content) => extractInboxItems(content, date, path),
      text,
    });
  }
  return {
    path: requirePath(params),
    apply: (current) =>
      current === undefined || current === "" || current.endsWith("\n")
        ? `${current ?? ""}${text}`
        : `${current}\n${text}`,
  };
}

type PositionedItem = NoteItem & { readonly position: number };

/** What an item read shows, apart from where the item sits in its note. */
function itemKey({ position: _position, ...item }: PositionedItem): string {
  return JSON.stringify(item);
}

/**
 * Check the candidate note before saving: surrounding content, such as an unclosed code fence or
 * indented lines below a reused placeholder, decides what readers see, and the new text can change
 * how later items parse. Require the new item, whole, plus every item that was already visible.
 */
function datedAppend(
  target: "inbox" | "records",
  path: string,
  section: {
    readonly base: string;
    readonly heading: "Follow-ups" | "Notes" | "Worklog";
    readonly items: (content: string) => readonly PositionedItem[];
    readonly text: string;
  },
): AppendPlan {
  return {
    path,
    apply: (current) => {
      const before = current ?? section.base;
      const { content, line } = appendSectionItem(before, section.heading, section.text);
      const after = section.items(content);
      const item = after.find((candidate) => candidate.position === line);
      const others = after.filter((candidate) => candidate !== item).map(itemKey);
      const existing = section.items(before).map(itemKey);
      if (item === undefined || others.join("\n") !== existing.join("\n")) {
        throw new NotesProviderError({
          code: "unreadable-item",
          message: `Appending this text would change what read ${target} shows, for example because ${path} or the text has an unclosed code fence, or the text starts like a checkbox. Fix the note or the text, then append again.`,
        });
      }
      if (Buffer.byteLength(JSON.stringify(item)) > MAX_ITEM_BYTES) {
        throw new NotesProviderError({
          code: "resource-limit",
          message: `This ${target} item is too large to read back whole; write longer text to a file and append a link to it.`,
        });
      }
      return content;
    },
  };
}

async function writeAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const path = requirePath(params);
  const content = params.content ?? "";
  const revision = params.revision ?? null;
  assertNoteSize(content);
  if (revision !== null) validateRevision(revision, "request");
  const mutation = validateMutation(
    await provider.write({ path, content, expectedRevision: revision }, signal),
    path,
  );
  return result(`Wrote ${mutation.path}`, {
    action: "write",
    path: mutation.path,
    revision: mutation.revision,
  });
}

async function editAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const notePath = requirePath(params);
  if (!params.edits || params.edits.length === 0) throw new Error("notes edit requires edits");
  const revision = requireExistingRevision(params);
  const note = validateDocument(await provider.read(notePath, signal), notePath);
  if (note.revision !== revision) throw conflict(notePath);
  const mutation = validateMutation(
    await provider.write(
      {
        path: notePath,
        content: applyExactEdits(note.content, params.edits),
        expectedRevision: revision,
      },
      signal,
    ),
    notePath,
  );
  return result(`Edited ${mutation.path}`, {
    action: "edit",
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
  return result(`Deleted ${mutation.path}`, { action: "delete", path: mutation.path });
}

async function searchAction(provider: NotesProvider, params: NotesParams, signal?: AbortSignal) {
  const query = requireSearchQuery(params);
  const limit = Math.min(params.limit ?? MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS);
  const candidates = validateSearchResults(await provider.search({ query, limit }, signal));
  const results = candidates.slice(0, limit);
  return result(formatSearch(results), {
    action: "search",
    results,
    ...(candidates.length > limit ? { truncated: true } : {}),
  });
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
        message: `Folder inventory exceeds ${MAX_PROVIDER_LIST_PAGES} provider pages.`,
      });
    }
    const pageLimit = Math.min(1_000, MAX_NOTE_COUNT - entries.length);
    if (pageLimit === 0) {
      throw new NotesProviderError({
        code: "resource-limit",
        message: `Folder inventory exceeds ${MAX_NOTE_COUNT} notes.`,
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
    if (isNotesProviderError(cause, "not-found")) return undefined;
    throw cause;
  }
}

function invalidCollectionCursor(): NotesProviderError {
  return new NotesProviderError({
    code: "invalid-path",
    message: "Notes continuation cursor no longer matches the folder contents.",
  });
}

export function applyExactEdits(original: string, edits: readonly ExactEdit[]): string {
  assertNoteSize(original);
  const payloadBytes = edits.reduce(
    (total, edit) => total + Buffer.byteLength(edit.oldText) + Buffer.byteLength(edit.newText),
    0,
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
  return next;
}

function requirePath(params: NotesParams): string {
  if (!params.path) throw new Error(`notes ${params.action} requires path`);
  return normalizeStorePath(params.path, true, true);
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
