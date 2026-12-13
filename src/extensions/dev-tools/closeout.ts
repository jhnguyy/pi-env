import { existsSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Data, Effect, Schedule, Schema, type Scope } from "effect";
import lockfile from "proper-lockfile";
import { Type, type Static } from "typebox";
import { execEffect } from "../../packages/pi/tool-adapter/exec";
import { parseGitHubPullRequestUrl } from "../../packages/git/github";
import * as RegisterContractTool from "../../packages/pi/tool-adapter/register-contract-tool";
import { txt } from "../../packages/tool-contract/result";
import type { ToolContract } from "../../packages/tool-contract/tool-contract";
import {
  renderCompactToolCall,
  renderTextToolResult,
} from "../../packages/pi/tool-rendering/tool-render";
import { isProtectedBranch, parseWorktreePorcelain, type WorktreeEntry } from "./cleanup-core";

type Exec = ExtensionAPI["exec"];

export interface CloseoutRequest {
  readonly pr?: string;
  readonly repoPath?: string;
}

export interface CloseoutResult {
  readonly prNumber: number;
  readonly prUrl: string;
  readonly baseBranch: string;
  readonly baseOid: string;
  readonly headBranch: string;
  readonly removedWorktree?: string;
  readonly deletedBranch: boolean;
}

export class CloseoutError extends Data.TaggedError("CloseoutError")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

const PullRequestSchema = Schema.Struct({
  state: Schema.String,
  mergedAt: Schema.NullOr(Schema.String),
  mergeCommit: Schema.NullOr(Schema.Struct({ oid: Schema.String })),
  url: Schema.String,
  headRefName: Schema.String,
  headRefOid: Schema.String,
  baseRefName: Schema.String,
  isCrossRepository: Schema.Boolean,
});

type PullRequest = typeof PullRequestSchema.Type;

export const CLOSEOUT_TOOL_PARAMETERS = Type.Object({
  pr: Type.Optional(
    Type.String({
      description: "GitHub pull request number or URL. Omit to resolve the current checkout.",
    }),
  ),
  repo: Type.Optional(
    Type.String({ description: "Local repository path. Defaults to the Pi working directory." }),
  ),
});
export type CloseoutToolInput = Static<typeof CLOSEOUT_TOOL_PARAMETERS>;

const CLOSEOUT_DESCRIPTION =
  "Verify and close out one merged GitHub pull request. Synchronizes its base branch, removes only its head worktree, and deletes its matching local branch. Waits up to two minutes for another closeout or a busy Git index lock. Invoke only after explicit user authorization for cleanup.";
const CLOSEOUT_PROMPT_SNIPPET =
  "Close out a verified merged GitHub pull request and clean up its local worktree and branch";
const CLOSEOUT_PROMPT_GUIDELINES = [
  "Use closeout only after the user explicitly confirms that the pull request is merged and requests cleanup.",
];

export function parseCloseoutArgs(args: string | undefined): CloseoutRequest {
  const tokens = (args ?? "").trim().split(/\s+/).filter(Boolean);
  let pr: string | undefined;
  let repoPath: string | undefined;

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === "--repo") {
      const value = tokens[index + 1];
      if (!value || value.startsWith("--")) throw new Error("--repo requires a path.");
      repoPath = value;
      index += 1;
      continue;
    }
    if (token.startsWith("--repo=")) {
      repoPath = token.slice("--repo=".length);
      if (!repoPath) throw new Error("--repo requires a path.");
      continue;
    }
    if (token.startsWith("--")) throw new Error(`Unknown closeout option: ${token}`);
    if (pr) throw new Error("Closeout accepts one PR number or GitHub PR URL.");
    pr = normalizePullRequestReference(token);
  }

  return { pr, repoPath };
}

function normalizePullRequestReference(value: string): string {
  if (/^[1-9][0-9]{0,9}$/.test(value)) return value;
  const parsed = parseGitHubPullRequestUrl(value);
  if (parsed) return parsed.url;
  throw new Error("Expected a PR number or GitHub PR URL.");
}

function closeoutFailure(message: string, cause?: unknown): CloseoutError {
  return new CloseoutError({ message, cause });
}

function run(
  exec: Exec,
  command: string,
  args: string[],
  options: { cwd?: string; timeout?: number; failOnNonZero?: boolean } = {},
) {
  return execEffect(exec, command, args, closeoutFailure, options);
}

const LOCK_RETRY = { times: 480, schedule: Schedule.spaced("250 millis") };
const WORKTREE_REMOVE_TIMEOUT_MS = 120_000;

function isCloseoutLockBusy(error: CloseoutError): boolean {
  return (
    typeof error.cause === "object" &&
    error.cause !== null &&
    "code" in error.cause &&
    error.cause.code === "ELOCKED"
  );
}

function acquireCloseoutLock(commonDir: string) {
  return Effect.acquireRelease(
    Effect.try({
      try: () =>
        lockfile.lockSync(commonDir, { lockfilePath: join(commonDir, "pi-closeout.lock") }),
      catch: (cause) => closeoutFailure(`Could not acquire closeout lock for ${commonDir}.`, cause),
    }).pipe(
      Effect.retry({ ...LOCK_RETRY, while: isCloseoutLockBusy }),
      Effect.mapError((error) =>
        isCloseoutLockBusy(error)
          ? closeoutFailure(
              `Timed out waiting for another closeout in ${commonDir} after 120 seconds.`,
              error,
            )
          : error,
      ),
    ),
    (release) => Effect.sync(release),
    { interruptible: true },
  );
}

function isIndexLockBusy(error: CloseoutError): boolean {
  return /Unable to create '[^\n]*[/\\]index\.lock': File exists\./i.test(error.message);
}

function decodePullRequest(raw: string): Effect.Effect<PullRequest, CloseoutError> {
  return Effect.try({
    try: () => JSON.parse(raw || "{}") as unknown,
    catch: (cause) => closeoutFailure("GitHub returned invalid pull request JSON.", cause),
  }).pipe(
    Effect.flatMap((value) => Schema.decodeUnknownEffect(PullRequestSchema)(value)),
    Effect.mapError((cause) =>
      cause instanceof CloseoutError
        ? cause
        : closeoutFailure("GitHub returned incomplete pull request metadata.", cause),
    ),
  );
}

function loadPullRequest(
  exec: Exec,
  cwd: string,
  requested: string,
  repository: string,
): Effect.Effect<PullRequest, CloseoutError> {
  const args = ["pr", "view", requested, "--repo", `github.com/${repository}`];
  args.push(
    "--json",
    "state,mergedAt,mergeCommit,url,headRefName,headRefOid,baseRefName,isCrossRepository",
  );
  return run(exec, "gh", args, { cwd }).pipe(
    Effect.flatMap((result) => decodePullRequest(result.stdout)),
  );
}

function gitText(
  exec: Exec,
  cwd: string,
  args: string[],
  timeout?: number,
): Effect.Effect<string, CloseoutError> {
  return run(exec, "git", args, { cwd, timeout }).pipe(
    Effect.map((result) => result.stdout.trim()),
  );
}

function gitExit(exec: Exec, cwd: string, args: string[]) {
  return run(exec, "git", args, { cwd, failOnNonZero: false }).pipe(
    Effect.map((result) => result.code),
  );
}

function ensure(condition: boolean, message: string): Effect.Effect<void, CloseoutError> {
  return condition ? Effect.void : Effect.fail(closeoutFailure(message));
}

interface GitRemoteRepository {
  readonly host: string;
  readonly repository: string;
  readonly resolvesSshAlias: boolean;
}

function normalizeRepositoryPath(value: string): string | undefined {
  const path = value.replace(/^\//, "").replace(/\.git$/, "");
  return /^[^/]+\/[^/]+$/.test(path) ? path.toLowerCase() : undefined;
}

function parseGitRemoteRepository(value: string): GitRemoteRepository | undefined {
  const trimmed = value.trim();
  if (trimmed.includes("://")) {
    try {
      const url = new URL(trimmed);
      const repository = normalizeRepositoryPath(url.pathname);
      if (!repository) return undefined;
      const protocol = url.protocol.toLowerCase();
      return {
        host: url.hostname.toLowerCase(),
        repository,
        resolvesSshAlias: protocol === "ssh:" || protocol === "git+ssh:",
      };
    } catch {
      return undefined;
    }
  }
  const scp = trimmed.match(/^(?:[^@]+@)?([^:/]+):(.+)$/);
  if (!scp) return undefined;
  const repository = normalizeRepositoryPath(scp[2]);
  return repository
    ? { host: scp[1].toLowerCase(), repository, resolvesSshAlias: true }
    : undefined;
}

function sshConfigHostname(raw: string): string | undefined {
  return raw
    .split("\n")
    .map((line) => line.trim().match(/^hostname\s+(\S+)$/i)?.[1])
    .find((hostname) => Boolean(hostname))
    ?.toLowerCase();
}

function githubRepositoryFromRemote(
  exec: Exec,
  cwd: string,
  value: string,
): Effect.Effect<string | void, CloseoutError> {
  const remote = parseGitRemoteRepository(value);
  if (!remote) return Effect.void;
  if (remote.host === "github.com") return Effect.succeed(remote.repository);
  if (!remote.resolvesSshAlias) return Effect.void;
  return run(exec, "ssh", ["-G", "--", remote.host], {
    cwd,
    failOnNonZero: false,
  }).pipe(
    Effect.map((result) =>
      result.code === 0 && sshConfigHostname(result.stdout) === "github.com"
        ? remote.repository
        : undefined,
    ),
  );
}

const selectGitHubRemote = Effect.fnUntraced(function* (
  exec: Exec,
  cwd: string,
  requestedRepository: string | undefined,
) {
  const names = (yield* gitText(exec, cwd, ["remote"])).split("\n").filter(Boolean);
  const candidates: Array<{ name: string; repository: string; urls: string[] }> = [];
  for (const name of names) {
    const urls = [
      ...new Set(
        (yield* gitText(exec, cwd, ["remote", "get-url", "--all", name]))
          .split("\n")
          .filter(Boolean),
      ),
    ];
    yield* ensure(urls.length > 0, `Remote ${name} has no effective fetch URL.`);
    for (const url of urls) {
      const repository = yield* githubRepositoryFromRemote(exec, cwd, url);
      if (repository) candidates.push({ name, repository, urls });
    }
  }
  const matches = requestedRepository
    ? candidates.filter((candidate) => candidate.repository === requestedRepository)
    : candidates;
  yield* ensure(
    matches.length > 0,
    requestedRepository
      ? `No configured GitHub fetch remote matches ${requestedRepository}. Configure a matching remote before closeout.`
      : "No configured GitHub fetch remote found. Configure a GitHub remote before closeout.",
  );
  yield* ensure(
    new Set(matches.map((candidate) => candidate.repository)).size === 1,
    "Multiple GitHub repositories are configured. Pass an explicit GitHub PR URL to select one.",
  );
  const rank = (name: string) => (name === "origin" ? 0 : name === "github" ? 1 : 2);
  matches.sort(
    (left, right) =>
      rank(left.name) - rank(right.name) ||
      (left.name < right.name ? -1 : left.name > right.name ? 1 : 0),
  );
  const selected = matches[0];
  yield* ensure(
    selected.urls.length === 1,
    `Remote ${selected.name} has multiple distinct effective fetch URLs. Configure one fetch URL before closeout.`,
  );
  yield* ensure(
    (yield* gitExit(exec, cwd, [
      "check-ref-format",
      `refs/remotes/${selected.name}/closeout-check`,
    ])) === 0,
    `Remote ${selected.name} has an invalid tracking namespace. Rename it before closeout.`,
  );
  return { name: selected.name, repository: selected.repository };
});

function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function pathContains(root: string, candidate: string): boolean {
  const path = relative(canonicalPath(root), canonicalPath(candidate));
  return path === "" || (!path.startsWith("..") && !isAbsolute(path));
}

function samePath(left: string, right: string): boolean {
  return canonicalPath(left) === canonicalPath(right);
}

function findWorktree(worktrees: WorktreeEntry[], branch: string): WorktreeEntry | undefined {
  return worktrees.find((entry) => entry.branch === branch);
}

function isDirty(exec: Exec, cwd: string): Effect.Effect<boolean, CloseoutError> {
  return gitText(exec, cwd, ["status", "--porcelain"]).pipe(
    Effect.map((status) => status.length > 0),
  );
}

function verifyWorktree(
  exec: Exec,
  worktree: WorktreeEntry,
  expectedBranch: string,
  label: string,
): Effect.Effect<void, CloseoutError> {
  return Effect.gen(function* () {
    const exists = yield* Effect.sync(() => existsSync(worktree.path));
    yield* ensure(exists, `${label} worktree is missing: ${worktree.path}`);
    const branch = yield* gitText(exec, worktree.path, ["branch", "--show-current"]);
    yield* ensure(
      branch === expectedBranch,
      `${label} worktree is not on branch ${expectedBranch}: ${worktree.path}`,
    );
    const dirty = yield* isDirty(exec, worktree.path);
    yield* ensure(!dirty, `${label} worktree has uncommitted changes: ${worktree.path}`);
  });
}

function verifyLocalHead(
  exec: Exec,
  cwd: string,
  branch: string,
  expectedOid: string,
): Effect.Effect<void, CloseoutError> {
  return gitText(exec, cwd, ["rev-parse", `refs/heads/${branch}^{commit}`]).pipe(
    Effect.flatMap((oid) =>
      ensure(oid === expectedOid, `Local branch ${branch} does not match the merged PR head.`),
    ),
  );
}

const resolvePullRequest = Effect.fnUntraced(function* (
  exec: Exec,
  lookupCwd: string,
  rawRequested: string | undefined,
) {
  const requested =
    rawRequested === undefined
      ? undefined
      : yield* Effect.try({
          try: () => normalizePullRequestReference(rawRequested),
          catch: (cause) => closeoutFailure("Expected a PR number or GitHub PR URL.", cause),
        });
  const requestedUrl = requested ? parseGitHubPullRequestUrl(requested) : undefined;
  const repoRoot = yield* gitText(exec, lookupCwd, ["rev-parse", "--show-toplevel"]);
  const remote = yield* selectGitHubRemote(
    exec,
    repoRoot,
    requestedUrl ? `${requestedUrl.owner}/${requestedUrl.repo}`.toLowerCase() : undefined,
  );
  const lookupReference =
    requested ?? (yield* gitText(exec, lookupCwd, ["branch", "--show-current"]));
  yield* ensure(
    Boolean(lookupReference),
    "Cannot resolve a PR from a detached checkout. Pass a PR number or GitHub PR URL.",
  );
  const pr = yield* loadPullRequest(exec, lookupCwd, lookupReference, remote.repository);
  const parsedUrl = parseGitHubPullRequestUrl(pr.url);
  if (!parsedUrl) return yield* closeoutFailure("GitHub returned an invalid pull request URL.");
  yield* ensure(
    `${parsedUrl.owner}/${parsedUrl.repo}`.toLowerCase() === remote.repository,
    `GitHub returned a pull request outside the selected repository ${remote.repository}.`,
  );
  const requestedNumber = requestedUrl?.number ?? (requested ? Number(requested) : undefined);
  yield* ensure(
    requestedNumber === undefined || parsedUrl.number === requestedNumber,
    `GitHub returned a different pull request than requested (${requestedNumber}).`,
  );
  return { pr, parsedUrl, repoRoot, remote };
});

function closeoutWorkflow(
  exec: Exec,
  cwd: string,
  request: CloseoutRequest,
  progress: (message: string) => void = () => {},
): Effect.Effect<CloseoutResult, CloseoutError, Scope.Scope> {
  return Effect.gen(function* () {
    progress("Verifying the merged pull request…");
    const lookupCwd = request.repoPath ? resolve(cwd, request.repoPath) : cwd;
    const { pr, parsedUrl, repoRoot, remote } = yield* resolvePullRequest(
      exec,
      lookupCwd,
      request.pr,
    );
    yield* ensure(
      pr.state === "MERGED" && Boolean(pr.mergedAt) && Boolean(pr.mergeCommit?.oid),
      `Pull request ${pr.url} is not merged.`,
    );
    yield* ensure(
      !pr.isCrossRepository,
      "Closeout does not delete local branches for fork pull requests.",
    );
    yield* ensure(pr.headRefName !== pr.baseRefName, "The PR head branch matches its base branch.");
    yield* ensure(
      !isProtectedBranch(pr.headRefName),
      `Refusing to delete protected branch ${pr.headRefName}.`,
    );

    const commonDir = yield* gitText(exec, repoRoot, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    progress("Acquiring the repository closeout lock…");
    yield* acquireCloseoutLock(commonDir);

    const worktrees = parseWorktreePorcelain(
      yield* gitText(exec, repoRoot, ["worktree", "list", "--porcelain"]),
    );
    const baseWorktree = findWorktree(worktrees, pr.baseRefName);
    const headWorktree = findWorktree(worktrees, pr.headRefName);
    yield* ensure(Boolean(baseWorktree), `Base branch ${pr.baseRefName} has no local worktree.`);
    if (headWorktree) {
      yield* ensure(
        !worktrees[0] || !samePath(headWorktree.path, worktrees[0].path),
        `Refusing to remove the repository's primary worktree: ${headWorktree.path}`,
      );
      yield* ensure(
        !pathContains(headWorktree.path, cwd),
        `Refusing to remove the worktree that contains the current Pi working directory: ${headWorktree.path}`,
      );
      yield* verifyWorktree(exec, headWorktree, pr.headRefName, "PR head");
    }
    yield* verifyWorktree(exec, baseWorktree!, pr.baseRefName, "Base branch");

    const localHeadRef = `refs/heads/${pr.headRefName}`;
    const localHeadExists =
      (yield* gitExit(exec, baseWorktree!.path, [
        "show-ref",
        "--verify",
        "--quiet",
        localHeadRef,
      ])) === 0;
    if (headWorktree) {
      yield* ensure(localHeadExists, `Local branch ${pr.headRefName} is missing.`);
    }
    if (localHeadExists) {
      yield* verifyLocalHead(exec, baseWorktree!.path, pr.headRefName, pr.headRefOid);
    }

    progress(`Fetching from ${remote.name}…`);
    const remoteUrl = `https://github.com/${remote.repository}.git`;
    yield* run(
      exec,
      "git",
      ["fetch", "--prune", "--no-tags", remoteUrl, `+refs/heads/*:refs/remotes/${remote.name}/*`],
      { cwd: baseWorktree!.path, timeout: 180_000 },
    );

    const localBaseRef = `refs/heads/${pr.baseRefName}`;
    const remoteBaseRef = `refs/remotes/${remote.name}/${pr.baseRefName}`;
    yield* ensure(
      (yield* gitExit(exec, baseWorktree!.path, [
        "show-ref",
        "--verify",
        "--quiet",
        localBaseRef,
      ])) === 0,
      `Local base branch ${pr.baseRefName} is missing.`,
    );
    yield* ensure(
      (yield* gitExit(exec, baseWorktree!.path, [
        "show-ref",
        "--verify",
        "--quiet",
        remoteBaseRef,
      ])) === 0,
      `Remote base branch ${remote.name}/${pr.baseRefName} is missing after fetch.`,
    );
    yield* ensure(
      (yield* gitExit(exec, baseWorktree!.path, [
        "merge-base",
        "--is-ancestor",
        localBaseRef,
        remoteBaseRef,
      ])) === 0,
      `Local base branch ${pr.baseRefName} cannot fast-forward to ${remote.name}/${pr.baseRefName}.`,
    );
    yield* ensure(
      (yield* gitExit(exec, baseWorktree!.path, [
        "merge-base",
        "--is-ancestor",
        pr.mergeCommit!.oid,
        remoteBaseRef,
      ])) === 0,
      `The merged PR commit is not present on ${remote.name}/${pr.baseRefName}.`,
    );

    if (headWorktree) yield* verifyWorktree(exec, headWorktree, pr.headRefName, "PR head");
    if (localHeadExists) {
      yield* verifyLocalHead(exec, baseWorktree!.path, pr.headRefName, pr.headRefOid);
    }
    progress(`Synchronizing ${pr.baseRefName} (including Git hooks)…`);
    yield* Effect.gen(function* () {
      yield* verifyWorktree(exec, baseWorktree!, pr.baseRefName, "Base branch");
      yield* run(exec, "git", ["merge", "--ff-only", remoteBaseRef], {
        cwd: baseWorktree!.path,
        timeout: 120_000,
      });
    }).pipe(
      Effect.retry({ ...LOCK_RETRY, while: isIndexLockBusy }),
      Effect.mapError((error) =>
        isIndexLockBusy(error)
          ? closeoutFailure(
              `Timed out waiting for the Git index lock after 120 seconds. ${error.message}`,
              error,
            )
          : error,
      ),
    );
    const baseOid = yield* gitText(exec, baseWorktree!.path, ["rev-parse", "HEAD"]);

    if (headWorktree) {
      const path = headWorktree.path;
      progress(`Removing worktree ${path}…`);
      yield* run(exec, "git", ["worktree", "remove", path], {
        cwd: baseWorktree!.path,
        timeout: WORKTREE_REMOVE_TIMEOUT_MS,
      }).pipe(
        Effect.mapError((error) =>
          closeoutFailure(
            `Synchronized ${pr.baseRefName} to ${baseOid.slice(0, 12)}, but could not confirm removal of ${path}. Closeout did not delete ${pr.headRefName}. Inspect the worktree and its Git registration before retrying.\n${error.message}`,
            error,
          ),
        ),
      );
    }

    let deletedBranch = false;
    if (localHeadExists) {
      progress(`Deleting local branch ${pr.headRefName}…`);
      yield* run(exec, "git", ["update-ref", "-d", localHeadRef, pr.headRefOid], {
        cwd: baseWorktree!.path,
        timeout: 30_000,
      });
      deletedBranch = true;
    }

    return {
      prNumber: parsedUrl.number,
      prUrl: parsedUrl.url,
      baseBranch: pr.baseRefName,
      baseOid,
      headBranch: pr.headRefName,
      removedWorktree: headWorktree?.path,
      deletedBranch,
    };
  });
}

export function closeoutPullRequest(
  exec: Exec,
  cwd: string,
  request: CloseoutRequest,
  signal?: AbortSignal,
  progress?: (message: string) => void,
): Promise<CloseoutResult> {
  const workflow = Effect.scoped(closeoutWorkflow(exec, cwd, request, progress));
  return signal ? Effect.runPromise(workflow, { signal }) : Effect.runPromise(workflow);
}

export function formatCloseoutResult(result: CloseoutResult): string {
  const worktree = result.removedWorktree
    ? `Removed worktree ${result.removedWorktree}.`
    : "The head worktree was already absent.";
  const branch = result.deletedBranch
    ? `Deleted local branch ${result.headBranch}.`
    : `Local branch ${result.headBranch} was already absent.`;
  return [
    `Closed out ${result.prUrl}.`,
    `Fast-forwarded ${result.baseBranch} to ${result.baseOid.slice(0, 12)}.`,
    worktree,
    branch,
  ].join("\n");
}

export function createCloseoutToolContract(
  exec: Exec,
): ToolContract<CloseoutToolInput, CloseoutResult, typeof CLOSEOUT_TOOL_PARAMETERS> {
  return {
    name: "closeout",
    label: "Close Out Pull Request",
    description: CLOSEOUT_DESCRIPTION,
    parameters: CLOSEOUT_TOOL_PARAMETERS,
    async execute(params, context) {
      const result = await closeoutPullRequest(
        exec,
        context.cwd,
        {
          pr: params.pr ? normalizePullRequestReference(params.pr) : undefined,
          repoPath: params.repo,
        },
        context.signal,
        context.progress,
      );
      return { content: [txt(formatCloseoutResult(result))], details: result };
    },
  };
}

type CloseoutRegistrationApi = Pick<ExtensionAPI, "exec" | "registerCommand" | "registerTool">;

export function registerCloseout(pi: CloseoutRegistrationApi): void {
  const contract = createCloseoutToolContract((command, args, options) =>
    pi.exec(command, args, options),
  );
  RegisterContractTool.registerContractTool(pi, {
    contract,
    piOptions: {
      exposure: "model-only",
      promptSnippet: CLOSEOUT_PROMPT_SNIPPET,
      promptGuidelines: CLOSEOUT_PROMPT_GUIDELINES,
      renderCall: (args, theme) =>
        renderCompactToolCall("closeout", args.pr ?? args.repo ?? "current pull request", theme),
      renderResult: (result, options, theme, context) =>
        renderTextToolResult("closeout", result, options, theme, context),
    },
  });

  pi.registerCommand("closeout", {
    description:
      "Close out one merged GitHub pull request without an LLM. Usage: /closeout [PR number-or-URL] [--repo <path>]. The repository defaults to the Pi working directory.",
    handler: async (args, ctx) => {
      try {
        await ctx.waitForIdle();
        const result = await closeoutPullRequest(
          pi.exec.bind(pi),
          ctx.cwd,
          parseCloseoutArgs(args),
          undefined,
          (message) => ctx.ui.setStatus("closeout", message),
        );
        ctx.ui.notify(formatCloseoutResult(result), "info");
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Closeout failed: ${message}`, "error");
      } finally {
        ctx.ui.setStatus("closeout", undefined);
      }
    },
  });
}
