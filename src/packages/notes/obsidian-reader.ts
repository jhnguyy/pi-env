import { createHash } from "node:crypto";
import { lstat, open, opendir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import {
  MAX_NOTE_BYTES,
  MAX_NOTE_COUNT,
  MAX_SEARCH_QUERY_LENGTH,
  MAX_SEARCH_RESULTS,
  NotesProviderError,
  type NoteDocument,
  type NoteEntry,
  type NoteSearchResult,
  type NotesListRequest,
  type NotesSearchRequest,
} from "./domain.ts";

const MARKDOWN_EXTENSION = ".md";
const MAX_SEARCH_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_VAULT_ENTRIES = 50_000;
const MAX_DIRECTORY_DEPTH = 64;

export interface ObsidianReaderOptions {
  /** Test and integration hook that runs after a read resolves its target. */
  readonly afterReadTargetResolved?: (notePath: string, target: string) => Promise<void>;
}

export interface ResolvedNote {
  readonly canonical: string;
  readonly device: number;
  readonly inode: number;
}

export async function resolveVaultRoot(vaultPath: string): Promise<string> {
  try {
    const root = await realpath(vaultPath);
    const rootStat = await stat(root);
    if (!rootStat.isDirectory()) {
      throw new NotesProviderError({
        code: "not-a-note",
        message: `Obsidian vault is not a directory: ${vaultPath}`,
      });
    }
    return root;
  } catch (cause) {
    throw providerError(cause, `Cannot open Obsidian vault: ${vaultPath}`);
  }
}

export class ObsidianReader {
  protected readonly root: string;
  private readonly readOptions: ObsidianReaderOptions;

  constructor(root: string, options: ObsidianReaderOptions = {}) {
    this.root = root;
    this.readOptions = options;
  }

  // oxlint-disable-next-line eslint/complexity -- Preserve existing control flow in the source move.
  async list(request: NotesListRequest, signal?: AbortSignal) {
    try {
      signal?.throwIfAborted();
      const explicitPrefix =
        request.prefix === undefined ? undefined : normalizePrefix(request.prefix);
      const cursor = decodeListCursor(request.cursor, explicitPrefix);
      const limit = Math.min(request.limit ?? MAX_NOTE_COUNT, MAX_NOTE_COUNT);
      const paths = (await walkMarkdownFiles(this.root, this.root, signal)).sort((left, right) =>
        left.localeCompare(right),
      );
      const entries: NoteEntry[] = [];
      let hasMore = false;
      for (const notePath of paths) {
        signal?.throwIfAborted();
        if (explicitPrefix && !notePath.startsWith(explicitPrefix)) continue;
        if (cursor !== undefined && notePath.localeCompare(cursor) <= 0) continue;
        if (entries.length === limit) {
          hasMore = true;
          break;
        }
        const metadata = await lstat(path.join(this.root, ...notePath.split("/")));
        if (!metadata.isFile() || metadata.nlink !== 1) continue;
        entries.push({ path: notePath, size: metadata.size, modifiedAt: metadata.mtimeMs });
      }
      return {
        entries,
        ...(hasMore && entries.length > 0
          ? { nextCursor: encodeListCursor(entries[entries.length - 1].path, explicitPrefix) }
          : {}),
      };
    } catch (cause) {
      throw providerError(cause, "Cannot list Obsidian notes");
    }
  }

  async read(notePath: string, signal?: AbortSignal): Promise<NoteDocument> {
    try {
      signal?.throwIfAborted();
      const normalized = normalizeNotePath(notePath);
      const target = await this.resolveExistingNote(normalized);
      await this.readOptions.afterReadTargetResolved?.(normalized, target.canonical);
      return await readDocument(target, normalized, signal);
    } catch (cause) {
      throw providerError(cause, `Cannot read note: ${notePath}`);
    }
  }

  // oxlint-disable-next-line eslint/complexity -- Preserve existing control flow in the source move.
  async search(
    request: NotesSearchRequest,
    signal?: AbortSignal,
  ): Promise<readonly NoteSearchResult[]> {
    if (request.query.trim().length === 0) {
      throw new NotesProviderError({
        code: "invalid-path",
        message: "Notes search requires a non-empty query.",
      });
    }
    if (request.query.length > MAX_SEARCH_QUERY_LENGTH) {
      throw resourceLimit(`Notes search query exceeds ${MAX_SEARCH_QUERY_LENGTH} characters.`);
    }
    try {
      const { entries: notes } = await this.list({ limit: MAX_NOTE_COUNT }, signal);
      const needle = request.query.toLocaleLowerCase();
      const limit = Math.min(request.limit ?? MAX_SEARCH_RESULTS, MAX_SEARCH_RESULTS);
      const results: NoteSearchResult[] = [];
      let scannedBytes = 0;
      for (const note of notes) {
        signal?.throwIfAborted();
        const estimatedBytes = note.size ?? MAX_NOTE_BYTES;
        if (scannedBytes + estimatedBytes > MAX_SEARCH_SCAN_BYTES) {
          throw resourceLimit(`Notes search scan exceeds ${MAX_SEARCH_SCAN_BYTES} bytes.`);
        }
        const document = await this.read(note.path, signal);
        scannedBytes += document.size ?? Buffer.byteLength(document.content);
        if (scannedBytes > MAX_SEARCH_SCAN_BYTES) {
          throw resourceLimit(`Notes search scan exceeds ${MAX_SEARCH_SCAN_BYTES} bytes.`);
        }
        const pathMatch = note.path.toLocaleLowerCase().includes(needle);
        const contentMatch = document.content.toLocaleLowerCase().includes(needle);
        if (!pathMatch && !contentMatch) continue;
        results.push({
          path: note.path,
          revision: document.revision,
          size: document.size,
          modifiedAt: document.modifiedAt,
          title: markdownTitle(document.content),
          snippet: matchingSnippet(document.content, needle),
        });
        if (results.length >= limit) break;
      }
      return results;
    } catch (cause) {
      throw providerError(cause, `Cannot search notes for: ${request.query}`);
    }
  }

  protected async resolveExistingNote(notePath: NormalizedNotePath): Promise<ResolvedNote> {
    const lexical = path.resolve(this.root, ...notePath.split("/"));
    assertLexicallyContained(this.root, lexical, notePath);
    let lexicalMetadata;
    try {
      await assertNoSymlinkPath(this.root, lexical, notePath, false);
      lexicalMetadata = await lstat(lexical);
    } catch (cause) {
      if (isMissingFileError(cause)) throw notFound(notePath, cause);
      throw cause;
    }
    if (lexicalMetadata.isSymbolicLink()) {
      throw new NotesProviderError({
        code: "path-escape",
        message: `Symbolic-link notes are not allowed: ${notePath}`,
      });
    }
    if (lexicalMetadata.nlink !== 1) {
      throw new NotesProviderError({
        code: "path-escape",
        message: `Hard-linked notes are not allowed: ${notePath}`,
      });
    }
    let canonical: string;
    try {
      canonical = await realpath(lexical);
    } catch (cause) {
      if (isMissingFileError(cause)) throw notFound(notePath, cause);
      throw cause;
    }
    assertCanonicalNote(this.root, canonical, notePath);
    const metadata = await stat(canonical);
    if (!metadata.isFile()) {
      throw new NotesProviderError({ code: "not-a-note", message: `Not a note file: ${notePath}` });
    }
    return {
      canonical,
      device: metadata.dev,
      inode: metadata.ino,
    };
  }
}

export async function readDocument(
  target: ResolvedNote,
  notePath: string,
  signal?: AbortSignal,
): Promise<NoteDocument> {
  const handle = await open(target.canonical, "r");
  try {
    const initial = await handle.stat();
    if (initial.dev !== target.device || initial.ino !== target.inode) {
      throw conflict(notePath);
    }
    if (initial.size > MAX_NOTE_BYTES) {
      throw resourceLimit(`Note ${notePath} exceeds ${MAX_NOTE_BYTES} bytes.`);
    }
    const buffer = Buffer.allocUnsafe(initial.size + 1);
    let total = 0;
    while (total < buffer.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    if (total > initial.size) throw conflict(notePath);
    const metadata = await handle.stat();
    if (
      metadata.dev !== initial.dev ||
      metadata.ino !== initial.ino ||
      metadata.size !== initial.size ||
      metadata.mtimeMs !== initial.mtimeMs ||
      metadata.ctimeMs !== initial.ctimeMs
    ) {
      throw conflict(notePath);
    }
    const bytes = buffer.subarray(0, total);
    const contentDigest = createHash("sha256").update(bytes).digest("base64url");
    const { dev, ino, mode, uid, gid, ctimeMs, mtimeMs } = metadata;
    const revision = createHash("sha256")
      .update(`${notePath}\0${dev}\0${ino}\0${mode}\0${uid}\0${gid}\0${ctimeMs}\0${contentDigest}`)
      .digest("base64url");
    return {
      path: notePath,
      content: bytes.toString("utf8"),
      revision,
      size: total,
      modifiedAt: mtimeMs,
    };
  } finally {
    await handle.close();
  }
}

function notFound(notePath: string, cause: unknown): NotesProviderError {
  return new NotesProviderError({
    code: "not-found",
    message: `Note not found: ${notePath}`,
    cause,
  });
}

export function conflict(notePath: string): NotesProviderError {
  return new NotesProviderError({
    code: "conflict",
    message: `Note changed since it was read: ${notePath}`,
  });
}

export function resourceLimit(message: string): NotesProviderError {
  return new NotesProviderError({ code: "resource-limit", message });
}

export function providerError(cause: unknown, message: string): unknown {
  if (cause instanceof NotesProviderError || isAbortError(cause)) return cause;
  return new NotesProviderError({ code: "io", message, cause });
}

declare const normalizedNotePath: unique symbol;
export type NormalizedNotePath = string & { readonly [normalizedNotePath]: true };

export function normalizeNotePath(input: string): NormalizedNotePath {
  const stripped = input.replaceAll("\\", "/");
  if (
    stripped.length === 0 ||
    stripped.length > 1_024 ||
    path.posix.isAbsolute(stripped) ||
    /^[A-Za-z]:\//.test(stripped) ||
    stripped.startsWith("@") ||
    stripped.includes(":") ||
    /[\x00-\x1f\x7f]/.test(stripped)
  ) {
    throw new NotesProviderError({ code: "invalid-path", message: `Invalid note path: ${input}` });
  }
  const rawSegments = stripped.split("/");
  const normalized = path.posix.normalize(stripped);
  if (
    rawSegments.includes("..") ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.split("/").some((part) => part.startsWith("."))
  ) {
    throw new NotesProviderError({
      code: "path-escape",
      message: `Note path escapes the vault: ${input}`,
    });
  }
  if (path.posix.extname(normalized).toLocaleLowerCase() !== MARKDOWN_EXTENSION) {
    throw new NotesProviderError({
      code: "not-a-note",
      message: `Note path must end in .md: ${input}`,
    });
  }
  return normalized as NormalizedNotePath;
}

function normalizePrefix(input: string): string {
  const stripped = input.replaceAll("\\", "/");
  if (stripped === "") return "";
  if (
    stripped.length > 1_024 ||
    path.posix.isAbsolute(stripped) ||
    stripped.startsWith("@") ||
    stripped.includes(":") ||
    /[\x00-\x1f\x7f]/.test(stripped)
  ) {
    throw new NotesProviderError({
      code: "invalid-path",
      message: `Invalid note prefix: ${input}`,
    });
  }
  const rawSegments = stripped.split("/");
  const normalized = path.posix.normalize(stripped).replace(/^\.\//, "");
  if (
    rawSegments.includes("..") ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.split("/").some((part) => part.startsWith("."))
  ) {
    throw new NotesProviderError({
      code: "path-escape",
      message: `Note prefix escapes the vault: ${input}`,
    });
  }
  return normalized;
}

function encodeListCursor(notePath: string, prefix: string | undefined): string {
  return Buffer.from(JSON.stringify({ v: 1, path: notePath, prefix: prefix ?? null })).toString(
    "base64url",
  );
}

function decodeListCursor(
  cursor: string | undefined,
  prefix: string | undefined,
): string | undefined {
  if (cursor === undefined) return undefined;
  try {
    const decoded = Buffer.from(cursor, "base64url").toString("utf8");
    const payload = JSON.parse(decoded) as {
      readonly v?: unknown;
      readonly path?: unknown;
      readonly prefix?: unknown;
    };
    const expectedPrefix = prefix ?? null;
    if (
      payload.v !== 1 ||
      typeof payload.path !== "string" ||
      payload.prefix !== expectedPrefix ||
      encodeListCursor(payload.path, prefix) !== cursor ||
      normalizeNotePath(payload.path) !== payload.path
    ) {
      throw new Error("noncanonical cursor");
    }
    return payload.path;
  } catch {
    throw new NotesProviderError({ code: "invalid-path", message: "Invalid notes list cursor." });
  }
}

export function assertCanonicalNote(root: string, candidate: string, source: string): void {
  assertLexicallyContained(root, candidate, source);
  const relative = path.relative(root, candidate).split(path.sep).join("/");
  if (relative.split("/").some((segment) => segment.startsWith("."))) {
    throw new NotesProviderError({
      code: "path-escape",
      message: `Note resolves into hidden vault metadata: ${source}`,
    });
  }
  if (path.posix.extname(relative).toLocaleLowerCase() !== MARKDOWN_EXTENSION) {
    throw new NotesProviderError({
      code: "not-a-note",
      message: `Note target must end in .md: ${source}`,
    });
  }
}

export function assertLexicallyContained(
  root: string,
  candidate: string,
  source: string,
  allowRoot = false,
): void {
  const relative = path.relative(root, candidate);
  if (
    (!allowRoot && relative === "") ||
    relative === ".." ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative)
  ) {
    throw new NotesProviderError({
      code: "path-escape",
      message: `Note path escapes the vault: ${source}`,
    });
  }
}

export async function assertNoSymlinkPath(
  root: string,
  candidate: string,
  source: string,
  allowMissing: boolean,
): Promise<void> {
  const relative = path.relative(root, candidate);
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    let metadata;
    try {
      metadata = await lstat(current);
    } catch (cause) {
      if (allowMissing && isMissingFileError(cause)) return;
      throw cause;
    }
    if (metadata.isSymbolicLink()) {
      throw new NotesProviderError({
        code: "path-escape",
        message: `Symbolic-link path segments are not allowed: ${source}`,
      });
    }
  }
}

interface WalkState {
  readonly paths: string[];
  entries: number;
}

// oxlint-disable-next-line eslint/complexity -- Preserve existing control flow in the source move.
async function walkMarkdownFiles(
  root: string,
  directory: string,
  signal?: AbortSignal,
  state: WalkState = { paths: [], entries: 0 },
  depth = 0,
): Promise<string[]> {
  signal?.throwIfAborted();
  if (depth > MAX_DIRECTORY_DEPTH) {
    throw resourceLimit(`Vault directory depth exceeds ${MAX_DIRECTORY_DEPTH}.`);
  }
  const entries = [];
  for await (const entry of await opendir(directory)) {
    signal?.throwIfAborted();
    state.entries += 1;
    if (state.entries > MAX_VAULT_ENTRIES) {
      throw resourceLimit(`Vault contains more than ${MAX_VAULT_ENTRIES} entries.`);
    }
    entries.push(entry);
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      await walkMarkdownFiles(root, absolute, signal, state, depth + 1);
      continue;
    }
    if (!entry.isFile() || path.extname(entry.name).toLocaleLowerCase() !== MARKDOWN_EXTENSION) {
      continue;
    }
    const notePath = path.relative(root, absolute).split(path.sep).join("/");
    if (!isPortableNotePath(notePath)) continue;
    state.paths.push(notePath);
    if (state.paths.length > MAX_NOTE_COUNT) {
      throw resourceLimit(`Vault contains more than ${MAX_NOTE_COUNT} Markdown notes.`);
    }
  }
  return state.paths;
}

function isPortableNotePath(notePath: string): boolean {
  try {
    return normalizeNotePath(notePath) === notePath;
  } catch {
    return false;
  }
}

function markdownTitle(content: string): string | undefined {
  return content.match(/^#\s+(.+)$/m)?.[1]?.trim();
}

function matchingSnippet(content: string, needle: string): string | undefined {
  const line = content
    .split(/\r?\n/)
    .find((candidate) => candidate.toLocaleLowerCase().includes(needle));
  if (!line) return undefined;
  const trimmed = line.trim();
  return trimmed.length > 240 ? `${trimmed.slice(0, 237)}...` : trimmed;
}

export function isMissingFileError(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "ENOENT";
}

function isAbortError(cause: unknown): boolean {
  return (
    typeof cause === "object" && cause !== null && "name" in cause && cause.name === "AbortError"
  );
}
