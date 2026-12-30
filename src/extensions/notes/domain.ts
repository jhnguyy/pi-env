export const MAX_NOTE_BYTES = 1_048_576;
export const MAX_NOTE_COUNT = 10_000;
export const MAX_SEARCH_QUERY_LENGTH = 1_000;
export const MAX_SEARCH_RESULTS = 100;
// A collection cursor can embed one full UTF-8 note path and its selection scope.
export const MAX_LIST_CURSOR_LENGTH = 16_384;
export const MAX_REVISION_LENGTH = 256;
export const MAX_EDIT_ITEMS = 8;
export const MAX_EDIT_TEXT_LENGTH = 8_192;
export const MAX_APPEND_LENGTH = 131_072;

export interface NoteEntry {
  readonly path: string;
  readonly revision?: string;
  readonly size?: number;
  readonly modifiedAt?: number;
}

export interface NoteDocument extends NoteEntry {
  readonly revision: string;
  readonly content: string;
}

export interface NoteSearchResult extends NoteEntry {
  readonly title?: string;
  readonly snippet?: string;
  readonly score?: number;
}

export interface ExactEdit {
  readonly oldText: string;
  readonly newText: string;
}

export interface NotesListRequest {
  readonly prefix?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface NotesListResult {
  readonly entries: readonly NoteEntry[];
  readonly nextCursor?: string;
}

/** Legacy providers can return a terminal array until they adopt provider pagination. */
export type NotesListResponse = NotesListResult | readonly NoteEntry[];

export interface NotesSearchRequest {
  readonly query: string;
  readonly limit?: number;
}

export interface NotesWriteRequest {
  readonly path: string;
  readonly content: string;
  /** null requires creation. A string requires the current revision to match. */
  readonly expectedRevision: string | null;
}

export interface NotesDeleteRequest {
  readonly path: string;
  readonly expectedRevision: string;
}

export interface NotesMutationResult {
  readonly path: string;
  readonly revision?: string;
}

/** Every registered provider implements this storage-neutral baseline contract. */
export interface NotesProvider {
  readonly id: string;
  list(request: NotesListRequest, signal?: AbortSignal): Promise<NotesListResponse>;
  read(path: string, signal?: AbortSignal): Promise<NoteDocument>;
  search(request: NotesSearchRequest, signal?: AbortSignal): Promise<readonly NoteSearchResult[]>;
  write(request: NotesWriteRequest, signal?: AbortSignal): Promise<NotesMutationResult>;
  delete(request: NotesDeleteRequest, signal?: AbortSignal): Promise<NotesMutationResult>;
}

export type NotesProviderErrorCode =
  | "invalid-path"
  | "invalid-revision"
  | "not-found"
  | "not-a-note"
  | "path-escape"
  | "ambiguous-edit"
  | "missing-edit"
  | "conflict"
  | "invalid-provider"
  | "duplicate-provider"
  | "provider-unavailable"
  | "resource-limit"
  | "unreadable-item"
  | "io";

interface NotesProviderFailure {
  readonly code: NotesProviderErrorCode;
  readonly message: string;
  readonly cause?: unknown;
}

// The standalone reader loads this contract without an Effect or Pi runtime.
export class NotesProviderError extends Error {
  readonly _tag = "NotesProviderError";
  readonly code: NotesProviderErrorCode;

  constructor(failure: NotesProviderFailure) {
    super(failure.message, failure);
    this.name = this._tag;
    this.code = failure.code;
  }
}

/** Match by tag: separately bundled entry points each carry their own error class. */
export function isNotesProviderError(
  cause: unknown,
  code?: NotesProviderErrorCode,
): cause is NotesProviderError {
  return (
    typeof cause === "object" &&
    cause !== null &&
    (cause as { readonly _tag?: unknown })._tag === "NotesProviderError" &&
    (code === undefined || (cause as { readonly code?: unknown }).code === code)
  );
}
