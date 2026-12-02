import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Effect } from "effect";
import { execEffect } from "../../packages/pi/tool-adapter/exec";
import { bound, record, text, type JsonRecord } from "./context";
import type { PullRequestContextBackend } from "./contract";

const PULL_REQUEST_CONTEXT_QUERY = `
query PiPrReviewContext(
  $owner: String!
  $repo: String!
  $number: Int!
  $pageSize: Int!
  $inlineCommentLimit: Int!
  $includeConversation: Boolean!
  $includeReviews: Boolean!
  $includeInline: Boolean!
  $conversationCursor: String
  $reviewsCursor: String
  $inlineCursor: String
) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      url
      title
      body
      state
      isDraft
      createdAt
      updatedAt
      author { login }
      baseRefName
      baseRefOid
      headRefName
      headRefOid
      comments(first: $pageSize, after: $conversationCursor) @include(if: $includeConversation) {
        totalCount
        pageInfo { hasNextPage endCursor }
        nodes {
          databaseId
          author { login }
          authorAssociation
          body
          createdAt
          updatedAt
          url
        }
      }
      reviews(first: $pageSize, after: $reviewsCursor) @include(if: $includeReviews) {
        totalCount
        pageInfo { hasNextPage endCursor }
        nodes {
          databaseId
          author { login }
          authorAssociation
          body
          state
          submittedAt
          url
          commit { oid }
        }
      }
      reviewThreads(first: $pageSize, after: $inlineCursor) @include(if: $includeInline) {
        totalCount
        pageInfo { hasNextPage endCursor }
        nodes {
          isResolved
          isCollapsed
          path
          line
          originalLine
          startLine
          originalStartLine
          diffSide
          startDiffSide
          comments(first: $inlineCommentLimit) {
            totalCount
            pageInfo { hasNextPage endCursor }
            nodes {
              databaseId
              author { login }
              authorAssociation
              body
              createdAt
              updatedAt
              url
              state
              outdated
              path
              line
              originalLine
              replyTo { databaseId }
              pullRequestReview { databaseId state }
            }
          }
        }
      }
    }
  }
}`;

function execError(message: string, cause?: unknown): Error {
  return new Error(message, { cause });
}

function parseGraphQlPullRequest(raw: string): JsonRecord {
  let root: JsonRecord;
  try {
    root = record(JSON.parse(raw || "{}")) ?? {};
  } catch (cause) {
    throw execError("GitHub returned invalid pull request context JSON.", cause);
  }
  if (Array.isArray(root.errors) && root.errors.length > 0) {
    const first = record(root.errors[0]);
    throw execError(
      `GitHub could not get pull request context: ${bound(text(first?.message) ?? "unknown GraphQL error", 500)}`,
    );
  }
  const pullRequest = record(record(record(root.data)?.repository)?.pullRequest);
  if (!pullRequest) throw execError("GitHub did not return the requested pull request.");
  return pullRequest;
}

export function createNativeReviewBackend(exec: ExtensionAPI["exec"]): PullRequestContextBackend {
  return {
    async lookupCurrentPullRequest({ cwd, signal }) {
      const effect = execEffect(
        exec,
        "gh",
        ["pr", "view", "--json", "url", "--jq", ".url"],
        execError,
        { cwd },
      );
      const result = await Effect.runPromise(effect, { signal });
      return result.stdout.trim() || undefined;
    },
    async fetchContext(request, { cwd, signal }) {
      const { reference, pageSize, inlineCommentLimit, conversation, reviews, inline } = request;
      const args = [
        "api",
        "graphql",
        "-f",
        `query=${PULL_REQUEST_CONTEXT_QUERY}`,
        "-F",
        `owner=${reference.owner}`,
        "-F",
        `repo=${reference.repo}`,
        "-F",
        `number=${reference.number}`,
        "-F",
        `pageSize=${pageSize}`,
        "-F",
        `inlineCommentLimit=${inlineCommentLimit}`,
        "-F",
        `includeConversation=${conversation !== undefined}`,
        "-F",
        `includeReviews=${reviews !== undefined}`,
        "-F",
        `includeInline=${inline !== undefined}`,
      ];
      for (const [name, value] of [
        ["conversationCursor", conversation?.after],
        ["reviewsCursor", reviews?.after],
        ["inlineCursor", inline?.after],
      ]) {
        // Cursors are untrusted strings. gh's typed flag (-F) interprets @ as a file path.
        if (value) args.push("-f", `${name}=${value}`);
      }
      const effect = execEffect(exec, "gh", args, execError, {
        cwd,
        failureDetail: "Could not get pull request context from GitHub.",
      });
      const result = await Effect.runPromise(effect, { signal });
      return parseGraphQlPullRequest(result.stdout);
    },
  };
}
