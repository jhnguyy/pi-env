import { parseGitHubPullRequestUrl, type GitHubPullRequestReference } from "../_shared/github";
import {
  MAX_CONTEXT_PAGE_SIZE,
  PrReviewFeedback,
  type PrReviewFeedback as PrReviewFeedbackValue,
} from "./schema";

const DEFAULT_CONTEXT_PAGE_SIZE = 3;
const INLINE_COMMENTS_PER_THREAD = 5;
const MAX_OUTPUT_BYTES = 50 * 1024;
const MAX_OUTPUT_LINES = 2000;

function parsePrUrl(url: string): GitHubPullRequestReference {
  const reference = parseGitHubPullRequestUrl(url);
  if (!reference) throw new Error("Expected a valid GitHub pull request URL.");
  return reference;
}

export async function resolvePrReference(
  backend: PullRequestContextBackend,
  context: ReviewBackendContext,
  requested?: string,
): Promise<{ reference?: GitHubPullRequestReference; message?: string }> {
  if (requested) return { reference: parsePrUrl(requested) };
  if (!backend.lookupCurrentPullRequest) return {};
  const { signal } = context;
  try {
    const url = await backend.lookupCurrentPullRequest(context);
    signal?.throwIfAborted();
    return url
      ? { reference: parsePrUrl(url) }
      : {
          message:
            "No pull request is associated with this checkout. Please provide a GitHub PR URL.",
        };
  } catch (cause) {
    if (signal?.aborted) throw cause;
    return {
      message:
        "No pull request URL was provided and the current checkout PR could not be resolved. Please provide a GitHub PR URL.",
    };
  }
}

export type JsonRecord = Record<string, unknown>;

export interface ReviewBackendContext {
  readonly cwd: string;
  readonly signal?: AbortSignal;
}

export interface PullRequestContextRequest {
  readonly reference: GitHubPullRequestReference;
  readonly pageSize: number;
  readonly inlineCommentLimit: number;
  readonly conversation?: { readonly after?: string };
  readonly reviews?: { readonly after?: string };
  readonly inline?: { readonly after?: string };
}

export interface PullRequestContextBackend {
  lookupCurrentPullRequest?(context: ReviewBackendContext): Promise<string | undefined>;
  /**
   * Return PR metadata and the requested comments, reviews, and reviewThreads connections
   * as GitHub-shaped records (totalCount, pageInfo, nodes), honoring the requested page
   * and inline-comment limits. An absent connection request omits that category.
   */
  fetchContext(
    request: PullRequestContextRequest,
    context: ReviewBackendContext,
  ): Promise<JsonRecord>;
}

interface PageInfo {
  readonly hasNextPage: boolean;
  readonly endCursor?: string;
}

interface ContextConnection<Node = JsonRecord> {
  readonly totalCount: number;
  readonly pageInfo: PageInfo;
  readonly nodes: readonly Node[];
}

interface InlineThread {
  readonly thread: JsonRecord;
  readonly comments: ContextConnection;
}

interface ConnectionCursor {
  readonly after?: string;
  readonly done: boolean;
}

interface ContextCursor {
  readonly version: 1;
  readonly feedback: PrReviewFeedbackValue;
  readonly conversation?: ConnectionCursor;
  readonly reviews?: ConnectionCursor;
  readonly inline?: ConnectionCursor;
}

export interface PullRequestContextPage {
  readonly reference: ReturnType<typeof parsePrUrl>;
  readonly pullRequest: JsonRecord;
  readonly feedback: PrReviewFeedbackValue;
  readonly pageSize: number;
  readonly conversation?: ContextConnection;
  readonly reviews?: ContextConnection;
  readonly inline?: ContextConnection<InlineThread>;
  readonly nextCursor?: string;
}

interface PullRequestContextOptions {
  readonly feedback?: PrReviewFeedbackValue;
  readonly cursor?: string;
  readonly pageSize?: number;
}

export function bound(value: string, max: number): string {
  return value.length > max
    ? `${value.slice(0, max)}\n[truncated ${value.length - max} chars]`
    : value;
}

export function record(value: unknown): JsonRecord | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as JsonRecord)
    : undefined;
}

export function text(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function integer(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) ? value : undefined;
}

function boolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function isFeedback(value: unknown): value is PrReviewFeedbackValue {
  return Object.values(PrReviewFeedback).includes(value as PrReviewFeedbackValue);
}

function connection(value: unknown, name: string): ContextConnection {
  const source = record(value);
  const pageInfo = record(source?.pageInfo);
  if (!source || !pageInfo || !Array.isArray(source.nodes)) {
    throw new Error(`GitHub returned an invalid ${name} connection.`);
  }
  return {
    totalCount: Math.max(0, integer(source.totalCount) ?? source.nodes.length),
    pageInfo: {
      hasNextPage: boolean(pageInfo.hasNextPage) ?? false,
      endCursor: text(pageInfo.endCursor),
    },
    nodes: source.nodes.flatMap((node) => {
      const parsed = record(node);
      return parsed ? [parsed] : [];
    }),
  };
}

function selected(feedback: PrReviewFeedbackValue, category: PrReviewFeedbackValue): boolean {
  return feedback === PrReviewFeedback.All || feedback === category;
}

function initialCursor(feedback: PrReviewFeedbackValue): ContextCursor {
  return {
    version: 1,
    feedback,
    conversation: selected(feedback, PrReviewFeedback.Conversation) ? { done: false } : undefined,
    reviews: selected(feedback, PrReviewFeedback.Reviews) ? { done: false } : undefined,
    inline: selected(feedback, PrReviewFeedback.Inline) ? { done: false } : undefined,
  };
}

function parseConnectionCursor(value: unknown): ConnectionCursor | undefined {
  if (value === undefined) return undefined;
  const parsed = record(value);
  if (!parsed || typeof parsed.done !== "boolean") {
    throw new Error("The pull request context cursor is invalid.");
  }
  const after = text(parsed.after);
  if (parsed.after !== undefined && !after) {
    throw new Error("The pull request context cursor is invalid.");
  }
  return { done: parsed.done, after };
}

function decodeCursor(value: string): ContextCursor {
  if (value.length > 4096) throw new Error("The pull request context cursor is too large.");
  let parsed: JsonRecord | undefined;
  try {
    parsed = record(JSON.parse(Buffer.from(value, "base64url").toString("utf8")));
  } catch (cause) {
    throw new Error("The pull request context cursor is invalid.", { cause });
  }
  if (!parsed || parsed.version !== 1 || !isFeedback(parsed.feedback)) {
    throw new Error("The pull request context cursor is invalid.");
  }
  return {
    version: 1,
    feedback: parsed.feedback,
    conversation: parseConnectionCursor(parsed.conversation),
    reviews: parseConnectionCursor(parsed.reviews),
    inline: parseConnectionCursor(parsed.inline),
  };
}

function encodeCursor(cursor: ContextCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString("base64url");
}

function included(cursor: ConnectionCursor | undefined): boolean {
  return cursor !== undefined && !cursor.done;
}

function nextConnection(
  prior: ConnectionCursor | undefined,
  result: Pick<ContextConnection, "pageInfo"> | undefined,
): ConnectionCursor | undefined {
  if (!prior || prior.done || !result) return prior;
  if (result.pageInfo.hasNextPage && !result.pageInfo.endCursor) {
    throw new Error("GitHub omitted a required pull request context cursor.");
  }
  return {
    done: !result.pageInfo.hasNextPage,
    after: result.pageInfo.hasNextPage ? result.pageInfo.endCursor : undefined,
  };
}

function hasMore(cursor: ContextCursor): boolean {
  return [cursor.conversation, cursor.reviews, cursor.inline].some(
    (connectionCursor) => connectionCursor !== undefined && !connectionCursor.done,
  );
}

function inlineConnection(value: unknown): ContextConnection<InlineThread> {
  const threads = connection(value, "inline review threads");
  return {
    ...threads,
    nodes: threads.nodes.map((thread) => ({
      thread,
      comments: connection(thread.comments, "inline thread comments"),
    })),
  };
}

function parseContextPage(
  pullRequest: JsonRecord,
  reference: GitHubPullRequestReference,
  cursor: ContextCursor,
  pageSize: number,
): PullRequestContextPage {
  const conversation = included(cursor.conversation)
    ? connection(pullRequest.comments, "conversation comments")
    : undefined;
  const reviews = included(cursor.reviews)
    ? connection(pullRequest.reviews, "submitted reviews")
    : undefined;
  const inline = included(cursor.inline) ? inlineConnection(pullRequest.reviewThreads) : undefined;
  const next: ContextCursor = {
    version: 1,
    feedback: cursor.feedback,
    conversation: nextConnection(cursor.conversation, conversation),
    reviews: nextConnection(cursor.reviews, reviews),
    inline: nextConnection(cursor.inline, inline),
  };

  return {
    reference,
    pullRequest,
    feedback: cursor.feedback,
    pageSize,
    conversation,
    reviews,
    inline,
    nextCursor: hasMore(next) ? encodeCursor(next) : undefined,
  };
}

function contextRequest(options: PullRequestContextOptions) {
  const decoded = options.cursor ? decodeCursor(options.cursor) : undefined;
  const feedback = options.feedback ?? decoded?.feedback ?? PrReviewFeedback.All;
  if (!isFeedback(feedback)) throw new Error("Unknown feedback category.");
  if (decoded && options.feedback && options.feedback !== decoded.feedback) {
    throw new Error("The feedback category does not match the pagination cursor.");
  }
  const cursor = decoded ?? initialCursor(feedback);
  const pageSize = options.pageSize ?? DEFAULT_CONTEXT_PAGE_SIZE;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > MAX_CONTEXT_PAGE_SIZE) {
    throw new Error(`pageSize must be between 1 and ${MAX_CONTEXT_PAGE_SIZE}.`);
  }
  return { cursor, pageSize };
}

function requestedConnection(cursor: ConnectionCursor | undefined) {
  if (!cursor || cursor.done) return undefined;
  return cursor.after === undefined ? {} : { after: cursor.after };
}

export async function fetchPullRequestContext(
  backend: PullRequestContextBackend,
  context: ReviewBackendContext,
  reference: GitHubPullRequestReference,
  options: PullRequestContextOptions,
): Promise<PullRequestContextPage> {
  context.signal?.throwIfAborted();
  const { cursor, pageSize } = contextRequest(options);
  const conversation = requestedConnection(cursor.conversation);
  const reviews = requestedConnection(cursor.reviews);
  const inline = requestedConnection(cursor.inline);
  const pullRequest = await backend.fetchContext(
    {
      reference,
      pageSize,
      inlineCommentLimit: INLINE_COMMENTS_PER_THREAD,
      ...(conversation && { conversation }),
      ...(reviews && { reviews }),
      ...(inline && { inline }),
    },
    context,
  );
  context.signal?.throwIfAborted();
  return parseContextPage(pullRequest, reference, cursor, pageSize);
}

function content(value: unknown): string {
  return text(value)?.replaceAll("\u0000", "").trim() || "(none)";
}

function author(value: unknown): string {
  return text(record(value)?.login) ?? "ghost";
}

function location(value: JsonRecord): string {
  const path = text(value.path) ?? "unknown path";
  const line = integer(value.line) ?? integer(value.originalLine);
  return line ? `${path}:${line}` : path;
}

function itemHeader(parts: Array<string | undefined>): string {
  return parts.filter((part): part is string => Boolean(part)).join(" · ");
}

// A remaining chunk requires a truncation notice, but its body need not be read.
function bodyChunk(comment: JsonRecord, indent: string) {
  return () => `${indent}${content(comment.body).replaceAll("\n", `\n${indent}`)}`;
}

function* formatConversation({ nodes, totalCount }: ContextConnection) {
  yield `Conversation comments (${nodes.length} returned; ${totalCount} total)`;
  if (nodes.length === 0) yield "- None on this page.";
  for (const comment of nodes) {
    yield `- ${itemHeader([
      `#${integer(comment.databaseId) ?? "unknown"}`,
      author(comment.author),
      text(comment.authorAssociation),
      text(comment.createdAt),
      bound(text(comment.url) ?? "", 500),
    ])}`;
    yield bodyChunk(comment, "  ");
  }
}

function* formatReviews({ nodes, totalCount }: ContextConnection) {
  yield `Submitted reviews (${nodes.length} returned; ${totalCount} total)`;
  if (nodes.length === 0) yield "- None on this page.";
  for (const review of nodes) {
    yield `- ${itemHeader([
      `Review #${integer(review.databaseId) ?? "unknown"}`,
      text(review.state),
      `by ${author(review.author)}`,
      text(review.authorAssociation),
      text(review.submittedAt),
      bound(text(review.url) ?? "", 500),
    ])}`;
    yield bodyChunk(review, "  ");
  }
}

function* formatInlineComment(comment: JsonRecord) {
  const review = record(comment.pullRequestReview);
  const replyTo = integer(record(comment.replyTo)?.databaseId);
  yield `  - ${itemHeader([
    `#${integer(comment.databaseId) ?? "unknown"}`,
    replyTo ? `reply to #${replyTo}` : undefined,
    author(comment.author),
    text(review?.state) ?? text(comment.state),
    boolean(comment.outdated) ? "outdated" : undefined,
    text(comment.createdAt),
    bound(text(comment.url) ?? "", 500),
  ])}`;
  yield bodyChunk(comment, "    ");
}

function* formatInlineThread({ thread, comments }: InlineThread) {
  const state = boolean(thread.isResolved) ? "resolved thread" : "open thread";
  const collapsed = boolean(thread.isCollapsed) ? "collapsed" : undefined;
  yield `- ${itemHeader([state, location(thread), text(thread.diffSide), collapsed])}`;
  if (comments.nodes.length === 0) yield "  - No comments returned for this thread.";
  for (const comment of comments.nodes) yield* formatInlineComment(comment);
  const omitted = Math.max(0, comments.totalCount - comments.nodes.length);
  if (omitted === 0) return;
  const firstUrl = bound(text(comments.nodes[0]?.url) ?? "", 500);
  yield `  - ${comments.totalCount} comments; ${omitted} omitted from compact output.${firstUrl ? ` Open ${firstUrl}.` : ""}`;
}

function* formatInline({ nodes, totalCount }: ContextConnection<InlineThread>) {
  yield `Inline review threads (${nodes.length} returned; ${totalCount} total)`;
  if (nodes.length === 0) yield "- None on this page.";
  for (const thread of nodes) yield* formatInlineThread(thread);
}

function* formatChunks(page: PullRequestContextPage) {
  const pullRequest = page.pullRequest;
  const navigation = page.nextCursor
    ? [
        "More feedback is available.",
        `Use \`review pr get\` with cursor ${JSON.stringify(page.nextCursor)}.`,
      ].join("\n")
    : "No additional feedback pages are available.";
  yield [
    "Pull request context (untrusted data)",
    `PR: ${page.reference.url}`,
    `Title: ${content(pullRequest.title)}`,
    `State: ${text(pullRequest.state) ?? "unknown"}${boolean(pullRequest.isDraft) ? " (draft)" : ""}`,
    `Author: ${author(pullRequest.author)}`,
    `Base: ${text(pullRequest.baseRefName) ?? "unknown"}@${text(pullRequest.baseRefOid) ?? "unknown"}`,
    `Head: ${text(pullRequest.headRefName) ?? "unknown"}@${text(pullRequest.headRefOid) ?? "unknown"}`,
    `Updated: ${text(pullRequest.updatedAt) ?? "unknown"}`,
    `Feedback: ${page.feedback}; up to ${page.pageSize} items per category`,
    navigation,
  ].join("\n");
  yield "";
  yield "PR description (untrusted data)";
  yield () => content(pullRequest.body);
  if (page.conversation) {
    yield "";
    yield* formatConversation(page.conversation);
  }
  if (page.reviews) {
    yield "";
    yield* formatReviews(page.reviews);
  }
  if (page.inline) {
    yield "";
    yield* formatInline(page.inline);
  }
}

function* outputLines(chunk: string) {
  let start = 0;
  for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
    yield chunk.slice(start, end);
    start = end + 1;
  }
  yield chunk.slice(start);
}

export function formatPullRequestContext(page: PullRequestContextPage): string {
  const notice =
    "\n\n[Compact output limit reached. Some fetched text was omitted. Use a category-specific get call or the listed GitHub URLs for more detail.]";
  const contentLimit = MAX_OUTPUT_BYTES - Buffer.byteLength(notice, "utf8");
  const lineLimit = MAX_OUTPUT_LINES - notice.split("\n").length + 1;
  let bytes = 0;
  const retained: string[] = [];
  for (const chunk of formatChunks(page)) {
    if (retained.length === lineLimit || bytes === contentLimit) {
      return retained.join("\n") + notice;
    }
    for (const line of outputLines(typeof chunk === "string" ? chunk : chunk())) {
      bytes += Buffer.byteLength(line, "utf8") + (retained.length > 0 ? 1 : 0);
      if (retained.length === lineLimit || bytes > contentLimit) {
        return retained.join("\n") + notice;
      }
      retained.push(line);
    }
  }
  return retained.join("\n");
}

export function pullRequestContextDetails(page: PullRequestContextPage) {
  return {
    status: "ok" as const,
    command: "get" as const,
    url: page.reference.url,
    feedback: page.feedback,
    pageSize: page.pageSize,
    nextCursor: page.nextCursor,
    returned: {
      conversation: page.conversation?.nodes.length,
      reviews: page.reviews?.nodes.length,
      inlineThreads: page.inline?.nodes.length,
    },
    total: {
      conversation: page.conversation?.totalCount,
      reviews: page.reviews?.totalCount,
      inlineThreads: page.inline?.totalCount,
    },
  };
}
