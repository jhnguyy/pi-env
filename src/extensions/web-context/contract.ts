import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { Type, type Static } from "typebox";
import { txt } from "../../packages/tool-contract/result";
import { defineToolContract } from "../../packages/tool-contract/tool-contract";
import { utf8Prefix } from "../../packages/text/utf8-prefix";

export const WebFetchMode = {
  Raw: "raw",
  Text: "text",
  Metadata: "metadata",
} as const;
export type WebFetchMode = (typeof WebFetchMode)[keyof typeof WebFetchMode];

export function parseWebUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (!["http:", "https:"].includes(parsed.protocol)) {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  return parsed;
}

export interface WebFetchBodyReader {
  read(): Promise<ReadableStreamReadResult<Uint8Array>>;
  cancel(reason?: unknown): Promise<void>;
  releaseLock(): void;
}

export interface WebFetchBody {
  getReader(): WebFetchBodyReader;
}

export interface WebFetchResponse {
  readonly headers: Pick<Headers, "get">;
  readonly status: number;
  readonly url: string;
  readonly body: WebFetchBody | null;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024;

export type WebFetch = (input: URL, init?: RequestInit) => Promise<WebFetchResponse>;
export interface WebFetchOptions {
  maxBytes?: number;
  maxResponseBytes?: number;
  mode?: WebFetchMode;
}

export const WebFetchFailureKind = {
  Url: "url",
  Request: "request",
  Body: "body",
} as const;
export type WebFetchFailureKind = (typeof WebFetchFailureKind)[keyof typeof WebFetchFailureKind];

export class WebFetchFailure extends Data.TaggedError("WebFetchFailure")<{
  readonly kind: WebFetchFailureKind;
  readonly url: string;
  readonly message: string;
  readonly cause: unknown;
}> {}

export interface WebFetchDependencies {
  readonly fetch: WebFetch;
  readonly signal?: AbortSignal;
}

export interface WebFetchResult {
  text: string;
  url: string;
  status: number;
  contentType: string | null;
  truncated: boolean;
  mode: WebFetchMode;
  rawBytes: number;
  outputBytes: number;
}

const webFetchAcceptHeader =
  "text/html, text/plain, application/json, application/xml, application/rss+xml, text/*;q=0.9, */*;q=0.1";

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function webFetchFailure(kind: WebFetchFailureKind, url: string, cause: unknown): WebFetchFailure {
  const label =
    kind === WebFetchFailureKind.Url
      ? "Invalid web URL"
      : kind === WebFetchFailureKind.Request
        ? "Web fetch request failed"
        : "Web fetch body read failed";
  return new WebFetchFailure({ kind, url, message: `${label}: ${errorMessage(cause)}`, cause });
}

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

function clipBytes(bytes: Uint8Array, maxBytes: number): { bytes: Uint8Array; truncated: boolean } {
  return bytes.byteLength > maxBytes
    ? { bytes: bytes.subarray(0, maxBytes), truncated: true }
    : { bytes, truncated: false };
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw signal.reason ?? new Error("Web fetch aborted");
}

function resolveMaxResponseBytes(maxResponseBytes: number | undefined): number {
  if (
    maxResponseBytes === undefined ||
    !Number.isFinite(maxResponseBytes) ||
    maxResponseBytes <= 0
  ) {
    return DEFAULT_MAX_RESPONSE_BYTES;
  }
  return Math.max(1, Math.min(Math.floor(maxResponseBytes), DEFAULT_MAX_RESPONSE_BYTES));
}

async function readResponseBytes(
  response: WebFetchResponse,
  signal: AbortSignal,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  const ceiling = resolveMaxResponseBytes(maxBytes);
  throwIfAborted(signal);
  if (!response.body) return clipBytes(new Uint8Array(await response.arrayBuffer()), ceiling);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  let truncated = false;
  const onAbort = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      throwIfAborted(signal);
      if (done) break;
      if (totalBytes + value.byteLength > ceiling) {
        const remaining = ceiling - totalBytes;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          totalBytes += remaining;
        }
        truncated = true;
        await reader.cancel("Response body exceeded size limit").catch(() => undefined);
        break;
      }
      chunks.push(value);
      totalBytes += value.byteLength;
    }
  } catch (cause) {
    throw signal.reason ?? cause;
  } finally {
    signal.removeEventListener("abort", onAbort);
    try {
      reader.releaseLock();
    } catch {
      // The lock may already be released by cancellation; ignore cleanup errors.
    }
  }
  return { bytes: concatChunks(chunks, totalBytes), truncated };
}

export function fetchWebTextEffect(
  rawUrl: string,
  options: WebFetchOptions,
  { fetch, signal: callerSignal }: WebFetchDependencies,
): Effect.Effect<WebFetchResult, WebFetchFailure> {
  const mode = options.mode ?? WebFetchMode.Text;
  const maxResponseBytes = resolveMaxResponseBytes(options.maxResponseBytes);
  return Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => parseWebUrl(rawUrl),
      catch: (cause) => webFetchFailure(WebFetchFailureKind.Url, rawUrl, cause),
    });
    const response = yield* Effect.tryPromise({
      try: (effectSignal) =>
        fetch(url, {
          redirect: "follow",
          signal: callerSignal ? AbortSignal.any([effectSignal, callerSignal]) : effectSignal,
          headers: { accept: webFetchAcceptHeader },
        }),
      catch: (cause) => webFetchFailure(WebFetchFailureKind.Request, url.toString(), cause),
    });
    const contentType = response.headers.get("content-type");
    const { bytes, truncated: bodyTruncated } = yield* Effect.tryPromise({
      try: (effectSignal) =>
        readResponseBytes(
          response,
          callerSignal ? AbortSignal.any([effectSignal, callerSignal]) : effectSignal,
          maxResponseBytes,
        ),
      catch: (cause) => webFetchFailure(WebFetchFailureKind.Body, url.toString(), cause),
    });
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const transformed = transformFetchedText(decoded, contentType, mode);
    const limit = Math.max(1, Math.min(options.maxBytes ?? 100_000, 1_000_000));
    const { text, bytes: outputBytes, truncated: outputTruncated } = utf8Prefix(transformed, limit);
    return {
      text,
      url: response.url,
      status: response.status,
      contentType,
      truncated: bodyTruncated || outputTruncated,
      mode,
      rawBytes: bytes.byteLength,
      outputBytes,
    };
  });
}

export async function fetchWebText(
  rawUrl: string,
  options: WebFetchOptions,
  dependencies: WebFetchDependencies,
): Promise<WebFetchResult> {
  const result = await Effect.runPromise(
    Effect.result(fetchWebTextEffect(rawUrl, options, dependencies)),
  );
  if (result._tag === "Failure") throw result.failure;
  return result.success;
}

function transformFetchedText(
  text: string,
  contentType: string | null,
  mode: WebFetchMode,
): string {
  const lowerContentType = contentType?.toLowerCase() ?? "";
  const mediaType = lowerContentType.split(";", 1)[0].trim();
  // Formatting through JavaScript numbers can change the response's JSON values.
  if (mediaType.endsWith("/json") || mediaType.endsWith("+json")) return text;
  switch (mode) {
    case WebFetchMode.Raw:
      return text;
    case WebFetchMode.Metadata:
      return extractMetadata(text, lowerContentType);
    case WebFetchMode.Text:
      return transformFetchedBodyText(text, lowerContentType);
  }
}

function transformFetchedBodyText(text: string, lowerContentType: string): string {
  if (lowerContentType.includes("html")) return extractHtmlText(text);
  if (
    lowerContentType.includes("xml") ||
    lowerContentType.includes("rss") ||
    lowerContentType.includes("atom")
  )
    return extractXmlText(text);
  return normalizeWhitespace(text);
}

function extractMetadata(text: string, contentType: string): string {
  if (!contentType.includes("html")) return text;
  const title = firstMatch(text, /<title[^>]*>([\s\S]*?)<\/title>/i);
  const description = firstMatch(
    text,
    /<meta\s+[^>]*(?:name|property)=["'](?:description|og:description)["'][^>]*content=["']([^"']*)["'][^>]*>/i,
  );
  const headings = [...text.matchAll(/<h([1-3])[^>]*>([\s\S]*?)<\/h\1>/gi)]
    .slice(0, 40)
    .map((match) => `${"#".repeat(Number(match[1]))} ${htmlToPlainText(match[2] ?? "")}`);
  const links = extractLinks(text)
    .slice(0, 80)
    .map((link) => `- ${link.text}${link.href ? ` — ${link.href}` : ""}`);
  return [
    title ? `# ${decodeEntities(title)}` : undefined,
    description ? decodeEntities(description) : undefined,
    headings.length ? `\n## Headings\n${headings.join("\n")}` : undefined,
    links.length ? `\n## Links\n${links.join("\n")}` : undefined,
  ]
    .filter(Boolean)
    .join("\n\n");
}

function extractHtmlText(html: string): string {
  const withoutNoise = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<script\b[\s\S]*?<\/script>/gi, " ")
    .replace(/<style\b[\s\S]*?<\/style>/gi, " ")
    .replace(/<noscript\b[\s\S]*?<\/noscript>/gi, " ")
    .replace(/<svg\b[\s\S]*?<\/svg>/gi, " ")
    .replace(/<(?:header|footer|nav|aside)\b[\s\S]*?<\/(?:header|footer|nav|aside)>/gi, " ");
  return htmlToPlainText(withoutNoise);
}

function htmlToPlainText(html: string): string {
  return normalizeWhitespace(
    decodeEntities(
      html
        .replace(/<\/(?:p|div|section|article|h[1-6]|li|tr|pre|blockquote)>/gi, "\n")
        .replace(/<br\s*\/?\s*>/gi, "\n")
        .replace(/<li\b[^>]*>/gi, "\n- ")
        .replace(/<[^>]+>/g, " "),
    ),
  );
}

function extractXmlText(xml: string): string {
  return normalizeWhitespace(
    decodeEntities(
      xml
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<\/(?:item|entry|channel|feed)>/gi, "\n\n")
        .replace(/<\/(?:title|link|description|summary|updated|published)>/gi, "\n")
        .replace(/<[^>]+>/g, " "),
    ),
  );
}

function extractLinks(html: string): Array<{ text: string; href: string }> {
  return [...html.matchAll(/<a\s+[^>]*href=["']([^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)].flatMap(
    (match) => {
      const link = {
        href: decodeEntities(match[1] ?? ""),
        text: htmlToPlainText(match[2] ?? "").slice(0, 120),
      };
      return link.text || link.href ? [link] : [];
    },
  );
}

function firstMatch(text: string, pattern: RegExp): string | undefined {
  const match = text.match(pattern);
  return match?.[1];
}

function decodeNumericEntity(match: string, raw: string, radix: 10 | 16): string {
  const codePoint = Number.parseInt(raw, radix);
  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return match;
  }
  return String.fromCodePoint(codePoint);
}

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (match, hex: string) => decodeNumericEntity(match, hex, 16))
    .replace(/&#(\d+);/g, (match, decimal: string) => decodeNumericEntity(match, decimal, 10));
}

function normalizeWhitespace(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .replace(/[\t ]+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const parameters = Type.Object({
  url: Type.String({ description: "http(s) URL to fetch." }),
  maxBytes: Type.Optional(
    Type.Number({
      description:
        "Maximum response bytes to return after extraction, capped at 1 MB. Default 100000.",
    }),
  ),
  mode: Type.Optional(
    Type.String({
      description:
        "Output mode: text (default, token-efficient), raw (unprocessed response text), or metadata (title/headings/links).",
    }),
  ),
});

/**
 * The host transport must enforce request policy, including on redirects, and honor cancellation.
 * Incoming response bodies are bounded by maxResponseBytes (default 5 MiB); maxBytes limits
 * returned text after extraction.
 */
export function createWebFetchContract(fetch: WebFetch) {
  return defineToolContract({
    name: "web_fetch",
    label: "Web Fetch",
    description: [
      "Fetch an http(s) URL as bounded text; no JS, clicks, auth, or visual inspection.",
      "Default mode='text' strips HTML boilerplate for lower token use; use mode='raw' only when exact markup matters.",
      "Use mode='metadata' for a compact title/headings/links view.",
      "Do not use for secrets, authenticated pages, forms, or side effects.",
    ].join("\n"),
    parameters,
    async execute(params: Static<typeof parameters>, { signal }) {
      const mode = Object.values(WebFetchMode).includes(params.mode as WebFetchMode)
        ? (params.mode as WebFetchMode)
        : WebFetchMode.Text;
      const result = await fetchWebText(
        params.url,
        { maxBytes: params.maxBytes, mode },
        { fetch, signal },
      );
      const header = [
        `URL: ${result.url}`,
        `Status: ${result.status}`,
        `Content-Type: ${result.contentType ?? "unknown"}`,
        `Mode: ${result.mode}`,
        `Raw-Bytes: ${result.rawBytes}`,
        `Output-Bytes: ${result.outputBytes}`,
        result.truncated ? "Truncated: true" : "Truncated: false",
        "",
      ].join("\n");
      return { content: [txt(`${header}${result.text}`)], details: result };
    },
  });
}
