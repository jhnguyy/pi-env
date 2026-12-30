import { randomUUID } from "node:crypto";
import {
  chmod,
  chown,
  link,
  lstat,
  mkdir,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import {
  MAX_NOTE_BYTES,
  NotesProviderError,
  type NotesDeleteRequest,
  type NotesMutationResult,
  type NotesProvider,
  type NotesWriteRequest,
} from "../../packages/notes/domain";
import {
  ObsidianReader,
  assertCanonicalNote,
  assertLexicallyContained,
  assertNoSymlinkPath,
  conflict,
  isMissingFileError,
  normalizeNotePath,
  providerError,
  readDocument,
  resolveVaultRoot,
  resourceLimit,
  type NormalizedNotePath,
  type ObsidianReaderOptions,
  type ResolvedNote,
} from "../../packages/notes/obsidian-reader";

type MutationOperation = "create" | "replace" | "delete";

export interface ObsidianProviderOptions extends ObsidianReaderOptions {
  /** Test and integration hook that runs immediately before the final precondition check. */
  readonly beforeCommit?: (target: string, operation: MutationOperation) => Promise<void>;
}

export async function createObsidianProvider(
  vaultPath: string,
  options: ObsidianProviderOptions = {},
): Promise<NotesProvider> {
  return new ObsidianProvider(await resolveVaultRoot(vaultPath), options);
}

class ObsidianProvider extends ObsidianReader implements NotesProvider {
  readonly id = "obsidian";

  constructor(
    root: string,
    private readonly options: ObsidianProviderOptions,
  ) {
    super(root, options);
  }

  async write(request: NotesWriteRequest, signal?: AbortSignal): Promise<NotesMutationResult> {
    try {
      signal?.throwIfAborted();
      assertContentSize(request.content);
      const normalized = normalizeNotePath(request.path);
      if (request.expectedRevision === null) {
        return await this.create(normalized, request.content, signal);
      }
      const expectedRevision = request.expectedRevision;
      const initial = await this.resolveExistingNote(normalized);
      return await withFileMutationQueue(initial.canonical, async () => {
        const current = await this.resolveExistingNote(normalized);
        if (!sameTarget(current, initial)) throw conflict(normalized);
        const document = await readDocument(current, normalized, signal);
        if (document.revision !== expectedRevision) throw conflict(normalized);
        const metadata = await stat(current.canonical);
        await atomicReplace(current.canonical, request.content, metadata, signal, async () => {
          await this.options.beforeCommit?.(current.canonical, "replace");
          await this.verifyCurrent(normalized, current, expectedRevision);
        });
        const writtenTarget = await this.resolveExistingNote(normalized);
        const written = await readDocument(writtenTarget, normalized, signal);
        return { path: normalized, revision: written.revision };
      });
    } catch (cause) {
      throw mutationError(cause, request.path, `Cannot write note: ${request.path}`);
    }
  }

  async delete(request: NotesDeleteRequest, signal?: AbortSignal): Promise<NotesMutationResult> {
    try {
      signal?.throwIfAborted();
      const normalized = normalizeNotePath(request.path);
      const initial = await this.resolveExistingNote(normalized);
      return await withFileMutationQueue(initial.canonical, async () => {
        signal?.throwIfAborted();
        const current = await this.resolveExistingNote(normalized);
        if (!sameTarget(current, initial)) throw conflict(normalized);
        const document = await readDocument(current, normalized, signal);
        if (document.revision !== request.expectedRevision) throw conflict(normalized);
        await this.options.beforeCommit?.(current.canonical, "delete");
        await this.verifyCurrent(normalized, current, request.expectedRevision);
        signal?.throwIfAborted();
        // Standard unlink cannot combine the revision check and commit against independent writers.
        await unlink(current.canonical);
        return { path: normalized };
      });
    } catch (cause) {
      throw mutationError(cause, request.path, `Cannot delete note: ${request.path}`);
    }
  }

  private async create(
    normalized: NormalizedNotePath,
    content: string,
    signal?: AbortSignal,
  ): Promise<NotesMutationResult> {
    signal?.throwIfAborted();
    await this.requireMissing(normalized);
    const initialTarget = await this.resolveWritableNote(normalized);
    return withFileMutationQueue(initialTarget, async () => {
      try {
        signal?.throwIfAborted();
        await this.requireMissing(normalized);
        const target = await this.resolveWritableNote(normalized);
        if (target !== initialTarget) throw conflict(normalized);
        await atomicCreate(target, content, signal, async () => {
          await this.options.beforeCommit?.(target, "create");
        });
        const writtenTarget = await this.resolveExistingNote(normalized);
        const written = await readDocument(writtenTarget, normalized, signal);
        return { path: normalized, revision: written.revision };
      } catch (cause) {
        if (isAlreadyExistsError(cause)) throw conflict(normalized);
        throw providerError(cause, `Cannot write note: ${normalized}`);
      }
    });
  }

  private async requireMissing(notePath: NormalizedNotePath): Promise<void> {
    try {
      await this.resolveExistingNote(notePath);
      throw conflict(notePath);
    } catch (cause) {
      if (cause instanceof NotesProviderError && cause.code === "not-found") return;
      throw cause;
    }
  }

  private async verifyCurrent(
    notePath: NormalizedNotePath,
    expectedTarget: ResolvedNote,
    expectedRevision: string,
  ): Promise<void> {
    const current = await this.resolveExistingNote(notePath);
    if (!sameTarget(current, expectedTarget)) throw conflict(notePath);
    const document = await readDocument(current, notePath);
    if (document.revision !== expectedRevision) throw conflict(notePath);
  }

  private async resolveWritableNote(notePath: NormalizedNotePath): Promise<string> {
    const lexical = path.resolve(this.root, ...notePath.split("/"));
    assertLexicallyContained(this.root, lexical, notePath);
    const parent = path.dirname(lexical);
    await assertNoSymlinkPath(this.root, parent, notePath, true);
    const existingParent = await nearestExistingParent(parent);
    const canonicalParent = await realpath(existingParent);
    assertCanonicalParentAllowed(this.root, canonicalParent, notePath);
    await mkdir(parent, { recursive: true });
    await assertNoSymlinkPath(this.root, parent, notePath, false);
    const verifiedParent = await realpath(parent);
    assertCanonicalParentAllowed(this.root, verifiedParent, notePath);
    const target = path.join(verifiedParent, path.basename(lexical));
    assertCanonicalNote(this.root, target, notePath);
    return target;
  }
}

function assertContentSize(content: string): void {
  if (Buffer.byteLength(content) > MAX_NOTE_BYTES) {
    throw resourceLimit(`Note content exceeds ${MAX_NOTE_BYTES} bytes.`);
  }
}

function sameTarget(left: ResolvedNote, right: ResolvedNote): boolean {
  return (
    left.canonical === right.canonical && left.device === right.device && left.inode === right.inode
  );
}

function mutationError(cause: unknown, notePath: string, message: string): unknown {
  if (cause instanceof NotesProviderError && cause.code === "not-found") {
    return conflict(notePath);
  }
  return providerError(cause, message);
}

function assertCanonicalParentAllowed(root: string, candidate: string, source: string): void {
  assertLexicallyContained(root, candidate, source, true);
  const relative = path.relative(root, candidate).split(path.sep).join("/");
  if (relative && relative.split("/").some((segment) => segment.startsWith("."))) {
    throw new NotesProviderError({
      code: "path-escape",
      message: `Note parent resolves into hidden vault metadata: ${source}`,
    });
  }
}

async function nearestExistingParent(candidate: string): Promise<string> {
  let current = candidate;
  while (true) {
    try {
      await lstat(current);
      return current;
    } catch (cause) {
      if (!isMissingFileError(cause)) throw cause;
      const parent = path.dirname(current);
      if (parent === current) throw cause;
      current = parent;
    }
  }
}

async function atomicCreate(
  target: string,
  content: string,
  signal: AbortSignal | undefined,
  beforeCommit: () => Promise<void>,
): Promise<void> {
  signal?.throwIfAborted();
  const temp = temporaryPath(target);
  try {
    await writeFile(temp, content, { encoding: "utf8", flag: "wx", mode: 0o600, signal });
    await beforeCommit();
    signal?.throwIfAborted();
    await link(temp, target);
  } finally {
    await unlink(temp).catch(() => undefined);
  }
}

async function atomicReplace(
  target: string,
  content: string,
  metadata: { mode: number; uid: number; gid: number },
  signal: AbortSignal | undefined,
  beforeCommit: () => Promise<void>,
): Promise<void> {
  signal?.throwIfAborted();
  const temp = temporaryPath(target);
  try {
    await writeFile(temp, content, { encoding: "utf8", flag: "wx", mode: 0o600, signal });
    if (process.platform !== "win32") {
      await chown(temp, metadata.uid, metadata.gid);
      await chmod(temp, metadata.mode & 0o7777);
    }
    await beforeCommit();
    signal?.throwIfAborted();
    // Standard rename cannot combine the revision check and commit against independent writers.
    await rename(temp, target);
  } catch (cause) {
    await unlink(temp).catch(() => undefined);
    throw cause;
  }
}

function temporaryPath(target: string): string {
  return path.join(path.dirname(target), `.${path.basename(target)}.${randomUUID()}.tmp`);
}

function isAlreadyExistsError(cause: unknown): boolean {
  return typeof cause === "object" && cause !== null && "code" in cause && cause.code === "EEXIST";
}
