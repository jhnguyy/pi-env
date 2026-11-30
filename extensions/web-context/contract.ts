import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import { Type, type Static } from "typebox";
import { txt } from "../_shared/result";
import { defineToolContract } from "../_shared/tool-contract";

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

export type WebFetch = (input: URL, init?: RequestInit) => Promise<WebFetchResponse>;
export interface WebFetchOptions {
  maxBytes?: number;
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

function combinedAbortSignal(
  effectSignal: AbortSignal,
  callerSignal?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  if (!callerSignal) return { signal: effectSignal, cleanup: () => undefined };
  const controller = new AbortController();
  const abort = (signal: AbortSignal) => {
    if (!controller.signal.aborted) controller.abort(signal.reason);
  };
  const onEffectAbort = () => abort(effectSignal);
  const onCallerAbort = () => abort(callerSignal);
  if (effectSignal.aborted) abort(effectSignal);
  else effectSignal.addEventListener("abort", onEffectAbort, { once: true });
  if (callerSignal.aborted) abort(callerSignal);
  else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      effectSignal.removeEventListener("abort", onEffectAbort);
      callerSignal.removeEventListener("abort", onCallerAbort);
    },
  };
}

async function readResponseBytes(
  response: WebFetchResponse,
  signal: AbortSignal,
): Promise<Uint8Array> {
  if (signal.aborted) throw signal.reason ?? new Error("Web fetch aborted");
  if (!response.body) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  const onAbort = () => {
    void reader.cancel(signal.reason).catch(() => undefined);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    while (true) {
      if (signal.aborted) throw signal.reason ?? new Error("Web fetch aborted");
      const { done, value } = await reader.read();
      if (signal.aborted) throw signal.reason ?? new Error("Web fetch aborted");
      if (done) break;
      chunks.push(value);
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
  const length = chunks.reduce((total, chunk) => total + chunk.byteLength, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function fetchWebTextEffect(
  rawUrl: string,
  options: WebFetchOptions,
  { fetch, signal: callerSignal }: WebFetchDependencies,
): Effect.Effect<WebFetchResult, WebFetchFailure> {
  const mode = options.mode ?? WebFetchMode.Text;
  return Effect.gen(function* () {
    const url = yield* Effect.try({
      try: () => parseWebUrl(rawUrl),
      catch: (cause) => webFetchFailure(WebFetchFailureKind.Url, rawUrl, cause),
    });
    const response = yield* Effect.tryPromise({
      try: async (effectSignal) => {
        const { signal, cleanup } = combinedAbortSignal(effectSignal, callerSignal);
        try {
          return await fetch(url, {
            redirect: "follow",
            signal,
            headers: { accept: webFetchAcceptHeader },
          });
        } finally {
          cleanup();
        }
      },
      catch: (cause) => webFetchFailure(WebFetchFailureKind.Request, url.toString(), cause),
    });
    const contentType = response.headers.get("content-type");
    const bytes = yield* Effect.tryPromise({
      try: async (effectSignal) => {
        const { signal, cleanup } = combinedAbortSignal(effectSignal, callerSignal);
        try {
          return await readResponseBytes(response, signal);
        } finally {
          cleanup();
        }
      },
      catch: (cause) => webFetchFailure(WebFetchFailureKind.Body, url.toString(), cause),
    });
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
    const transformed = transformFetchedText(decoded, contentType, mode);
    const limit = Math.max(1, Math.min(options.maxBytes ?? 100_000, 1_000_000));
    const encoded = new TextEncoder().encode(transformed);
    const truncated = encoded.byteLength > limit;
    const text = truncateUtf8(transformed, limit);
    return {
      text,
      url: response.url,
      status: response.status,
      contentType,
      truncated,
      mode,
      rawBytes: bytes.byteLength,
      outputBytes: Math.min(encoded.byteLength, limit),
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
  if (lowerContentType.includes("json")) return compactJsonText(text);
  return normalizeWhitespace(text);
}

function extractMetadata(text: string, contentType: string): string {
  if (!contentType.includes("html")) return compactJsonText(text);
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

function compactJsonText(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return normalizeWhitespace(text);
  }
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

function decodeEntities(value: string): string {
  return value
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
      String.fromCodePoint(Number.parseInt(hex, 16)),
    )
    .replace(/&#(\d+);/g, (_match, decimal: string) =>
      String.fromCodePoint(Number.parseInt(decimal, 10)),
    );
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

function truncateUtf8(text: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).byteLength <= maxBytes) return text;
  let output = "";
  let used = 0;
  for (const char of text) {
    const length = encoder.encode(char).byteLength;
    if (used + length > maxBytes) break;
    output += char;
    used += length;
  }
  return output;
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
 * The host transport must enforce request policy, including on redirects, honor cancellation,
 * and bound the incoming body. maxBytes limits returned text, not bytes read from the transport.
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
