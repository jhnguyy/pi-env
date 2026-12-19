import { readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import {
  MAX_NOTE_BYTES,
  MAX_NOTE_COUNT,
  MAX_REVISION_LENGTH,
  NotesProviderError,
  type NotesProvider,
} from "../../src/extensions/notes/domain.ts";

async function body(response: Response, maxBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Empty Notes response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new Error("Notes response exceeded its byte budget");
      }
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally {
    reader.releaseLock();
  }
}

function rows(text: string): { path: string; size?: number; snippet?: string }[] {
  const data: unknown = JSON.parse(text);
  if (!Array.isArray(data) || data.some((row) => !row || typeof row.path !== "string")) {
    throw new Error("Expected Notes rows with paths");
  }
  return data.filter(
    ({ path }) =>
      /\.md$/i.test(path) &&
      !/[:\\\x00-\x1f\x7f]/.test(path) &&
      !path.startsWith("@") &&
      path.split("/").every((part: string) => part && !part.startsWith(".")),
  );
}

function file(path: string) {
  return `files/${path.split("/").map(encodeURIComponent).join("/")}`;
}
function isRevision(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= MAX_REVISION_LENGTH &&
    value !== "*" &&
    !value.startsWith("W/") &&
    !/[^\x21-\x7e]|[",]/.test(value)
  );
}
function guard(revision: string | null): Record<string, string> {
  if (revision === null) return { "If-None-Match": "*" };
  if (!isRevision(revision)) throw new Error("Expected one concrete Notes revision");
  return { "If-Match": `"${revision}"` };
}

/** A fresh provider per contract call keeps one inventory across that call's provider pages. */
export function createServiceProvider(): NotesProvider {
  const root = process.env.ROAM_NOTES_URL;
  const tokenFile = process.env.ROAM_NOTES_TOKEN_FILE;
  if (!root || !tokenFile || !isAbsolute(tokenFile))
    throw new Error("Configure ROAM_NOTES_URL and an absolute ROAM_NOTES_TOKEN_FILE on the worker");
  const url = new URL(root);
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash)
    throw new Error("Expected a credential-free HTTPS Notes URL");
  const base = url.href.endsWith("/") ? url.href : `${url.href}/`;
  async function request(route: string, init: RequestInit, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const token = (await readFile(tokenFile!, { encoding: "utf8", signal })).trim();
    if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw new Error("Invalid Notes bearer file");
    const deadline = AbortSignal.timeout(30_000);
    const response = await fetch(base + route, {
      ...init,
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      headers: { ...init.headers, Authorization: `Bearer ${token}` },
    });
    if (response.ok) return response;
    await response.body?.cancel();
    throw new NotesProviderError({
      code:
        response.status === 404
          ? "not-found"
          : response.status === 409 || response.status === 412
            ? "conflict"
            : "io",
      message: `Notes service refused ${init.method ?? "GET"} (HTTP ${response.status})`,
    });
  }
  async function mutate(
    path: string,
    revision: string | null,
    content: string | undefined,
    signal?: AbortSignal,
  ) {
    const response = await request(
      file(path),
      {
        method: content === undefined ? "DELETE" : "PUT",
        headers: {
          ...guard(revision),
          ...(content !== undefined && { "Content-Type": "text/markdown; charset=utf-8" }),
        },
        body: content,
      },
      signal,
    );
    const receipt = JSON.parse(await body(response, 8192));
    if (receipt?.ok !== true || receipt.path !== path || !isRevision(receipt.revision))
      throw new Error("Invalid Notes mutation receipt; read back before retrying");
    return { path, revision: receipt.revision };
  }
  let inventory: ReturnType<typeof rows> | undefined;
  return {
    id: "notes-service",
    async list({ prefix = "", limit = 1000, cursor }, signal) {
      inventory ??= rows(await body(await request("files", {}, signal), 8 * 1024 * 1024));
      const matching = inventory.filter((row) => row.path.startsWith(prefix));
      if (matching.length > MAX_NOTE_COUNT)
        throw new Error("Notes inventory exceeds the contract limit");
      const offset = Number(cursor ?? 0);
      const entries = matching
        .slice(offset, offset + limit)
        .map(({ path, size }) => ({ path, size }));
      const end = offset + entries.length;
      return { entries, ...(end < matching.length && { nextCursor: String(end) }) };
    },
    async read(path, signal) {
      const response = await request(file(path), {}, signal);
      const content = await body(response, MAX_NOTE_BYTES);
      const revision = response.headers.get("X-Note-Rev");
      if (response.headers.get("X-Note-Path") !== path || !isRevision(revision))
        throw new Error("Invalid Notes read receipt");
      return { path, revision, content };
    },
    async search({ query, limit }, signal) {
      const response = await request(`search?${new URLSearchParams({ q: query })}`, {}, signal);
      return rows(await body(response, MAX_NOTE_BYTES))
        .slice(0, limit)
        .map(({ path, snippet }) => ({ path, snippet }));
    },
    write: ({ path, content, expectedRevision }, signal) =>
      mutate(path, expectedRevision, content, signal),
    delete: ({ path, expectedRevision }, signal) =>
      mutate(path, expectedRevision, undefined, signal),
  };
}
