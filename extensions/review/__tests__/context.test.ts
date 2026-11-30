import { describe, expect, it, vi } from "vitest";
import { createReviewContract, type PullRequestContextBackend } from "../contract";
import type { PrReviewParams } from "../schema";

const url = "https://github.com/o/r/pull/1";
const connection = (nodes: unknown[] = [], more = false) => ({
  totalCount: nodes.length,
  nodes,
  pageInfo: { hasNextPage: more, endCursor: more ? "next" : null },
});

function fixture(lookupCurrentPullRequest?: PullRequestContextBackend["lookupCurrentPullRequest"]) {
  const fetchContext = vi.fn<PullRequestContextBackend["fetchContext"]>();
  const contract = createReviewContract({ fetchContext, lookupCurrentPullRequest });
  const get = (
    options: Omit<PrReviewParams, "command" | "action"> = { url },
    signal?: AbortSignal,
  ) =>
    contract.execute({ command: "pr", action: "get", ...options }, { cwd: "/invocation", signal });
  return { get, fetchContext };
}

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, resolve: release };
}

describe("pull request context", () => {
  it("requests three items per category by default and omits completed categories on continuation", async () => {
    const { get, fetchContext } = fixture();
    fetchContext
      .mockResolvedValueOnce({
        comments: connection([{ body: "first" }], true),
        reviews: connection(),
        reviewThreads: connection(),
      })
      .mockResolvedValueOnce({ comments: connection([{ body: "last" }]) });
    const first = await get({ url: `${url}/files` });
    expect(fetchContext).toHaveBeenNthCalledWith(
      1,
      {
        reference: { url, owner: "o", repo: "r", number: 1 },
        pageSize: 3,
        inlineCommentLimit: 5,
        conversation: {},
        reviews: {},
        inline: {},
      },
      { cwd: "/invocation", signal: undefined },
    );
    const cursor = first.details.status === "ok" ? first.details.nextCursor : undefined;
    expect(cursor).toBeTypeOf("string");
    const last = await get({ url, cursor });
    expect(fetchContext.mock.calls[1][0]).toMatchObject({ conversation: { after: "next" } });
    expect(fetchContext.mock.calls[1][0].reviews).toBeUndefined();
    expect(fetchContext.mock.calls[1][0].inline).toBeUndefined();
    expect(last.content[0]).toMatchObject({ type: "text", text: expect.stringContaining("last") });
    expect(last.details).toMatchObject({ status: "ok", nextCursor: undefined });
  });

  it.each(["conversation", "reviews", "inline"] as const)(
    "fetches only %s feedback",
    async (feedback) => {
      const { get, fetchContext } = fixture();
      const field = { conversation: "comments", reviews: "reviews", inline: "reviewThreads" }[
        feedback
      ];
      fetchContext.mockResolvedValue({ [field]: connection() });
      const page = await get({ url, feedback, pageSize: 5 });
      expect(page.details).toMatchObject({ status: "ok", feedback });
      const request = fetchContext.mock.calls[0][0];
      expect(request.pageSize).toBe(5);
      expect(
        ["conversation", "reviews", "inline"].filter((key) => Object.hasOwn(request, key)),
      ).toEqual([feedback]);
    },
  );

  it("rejects invalid input and mismatched cursor categories before fetching", async () => {
    const { get, fetchContext } = fixture();
    for (const [options, error] of [
      ...[0, 6, 1.5].map((pageSize) => [{ url, pageSize }, "pageSize"] as const),
      [{ url: "invalid" }, "valid GitHub"],
      ...[
        "bad",
        "x".repeat(4097),
        Buffer.from(JSON.stringify({ version: 2 })).toString("base64url"),
      ].map((cursor) => [{ url, cursor }, "cursor"] as const),
      [
        {
          url,
          feedback: "inline",
          cursor: Buffer.from(
            JSON.stringify({ version: 1, feedback: "reviews", reviews: { done: false } }),
          ).toString("base64url"),
        },
        "does not match",
      ],
    ] as const) {
      expect(await get(options)).toMatchObject({
        isError: true,
        details: { error: expect.stringContaining(error) },
      });
    }
    expect(fetchContext).not.toHaveBeenCalled();
  });

  it.each([
    [{ comments: {} }, /invalid.*connection/],
    [{ comments: { ...connection([], true), pageInfo: { hasNextPage: true } } }, /omitted.*cursor/],
  ])("reports malformed context data", async (page, error) => {
    const { get, fetchContext } = fixture();
    fetchContext.mockResolvedValue(page);
    expect(await get({ url, feedback: "conversation" })).toMatchObject({
      isError: true,
      details: { error: expect.stringMatching(error) },
    });
  });

  it("uses only host-supplied checkout lookup and keeps missing URLs distinct from failures", async () => {
    const noLookup = fixture();
    expect(await noLookup.get({})).toMatchObject({ details: { status: "needs_url" } });
    expect(noLookup.fetchContext).not.toHaveBeenCalled();
    const lookup = vi
      .fn<NonNullable<PullRequestContextBackend["lookupCurrentPullRequest"]>>()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue(`${url}/files`);
    const { get, fetchContext } = fixture(lookup);
    fetchContext.mockRejectedValue(new Error("context unavailable"));
    expect(await get({})).toMatchObject({ details: { status: "needs_url" } });
    expect(fetchContext).not.toHaveBeenCalled();
    expect(await get({})).toMatchObject({
      isError: true,
      details: { status: "failed", error: "context unavailable" },
    });
    expect(lookup).toHaveBeenLastCalledWith({ cwd: "/invocation", signal: undefined });
    expect(fetchContext.mock.calls[0][0].reference.url).toBe(url);
    await get({ url });
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it.each(["lookup", "fetch"] as const)(
    "waits for a cancelled %s backend and reports failure",
    async (operation) => {
      const controller = new AbortController();
      const ready = latch();
      const release = latch();
      const cancelled = latch();
      const backend = async ({ signal }: { signal?: AbortSignal }): Promise<never> => {
        expect(signal).toBe(controller.signal);
        signal!.addEventListener("abort", () => cancelled.resolve(), { once: true });
        ready.resolve();
        await release.promise;
        throw new Error("cancelled");
      };
      const { get, fetchContext } = fixture(operation === "lookup" ? backend : undefined);
      if (operation === "fetch")
        fetchContext.mockImplementation((_request, context) => backend(context));
      let settled = false;
      const pending = get(operation === "lookup" ? {} : { url }, controller.signal).finally(() => {
        settled = true;
      });
      await ready.promise;
      try {
        controller.abort();
        await cancelled.promise;
        expect(settled).toBe(false);
      } finally {
        release.resolve();
      }
      expect(await pending).toMatchObject({
        isError: true,
        details: { status: "failed", error: "cancelled" },
      });
      if (operation === "lookup") expect(fetchContext).not.toHaveBeenCalled();
    },
  );

  it("does not read later comment bodies once the output is full", async () => {
    const { get, fetchContext } = fixture();
    const omittedBody = vi.fn(() => "This body cannot fit");
    fetchContext.mockResolvedValue({
      comments: connection([
        { body: `visible first line\n${"é".repeat(50 * 1024)}` },
        {
          get body() {
            return omittedBody();
          },
        },
      ]),
    });

    const result = await get({ url, feedback: "conversation" });
    expect(result.content[0]).toMatchObject({
      type: "text",
      text: expect.stringMatching(/visible first line[\s\S]*Compact output limit reached/),
    });
    expect(omittedBody).not.toHaveBeenCalled();
  });

  it("does not read a comment body when its header uses the final line", async () => {
    const { get, fetchContext } = fixture();
    const body = vi.fn(() => "This body cannot fit");
    fetchContext.mockResolvedValue({
      body: "line\n".repeat(1983),
      comments: connection([
        {
          databaseId: 123,
          get body() {
            return body();
          },
        },
      ]),
    });

    const result = await get({ url, feedback: "conversation" });
    const first = result.content[0];
    const lines = first.type === "text" ? first.text.split("\n") : [];
    expect(lines).toHaveLength(2000);
    expect(lines.slice(-3)).toEqual([
      "- #123 · ghost",
      "",
      expect.stringContaining("Compact output limit reached"),
    ]);
    expect(body).not.toHaveBeenCalled();
  });

  it("rejects malformed inline connections even when the description fills the output", async () => {
    const { get, fetchContext } = fixture();
    fetchContext.mockResolvedValue({
      body: "x".repeat(50 * 1024),
      reviewThreads: connection([{ comments: {} }]),
    });

    expect(await get({ url, feedback: "inline" })).toMatchObject({
      isError: true,
      details: { error: expect.stringContaining("invalid inline thread comments connection") },
    });
  });

  it.each(["é".repeat(50 * 1024), "line\n".repeat(2001)])(
    "bounds total output and labels untrusted text",
    async (body) => {
      const { get, fetchContext } = fixture();
      fetchContext.mockResolvedValue({ body, comments: connection([], true) });
      const result = await get({ url, feedback: "conversation" });
      const first = result.content[0];
      const output = first.type === "text" ? first.text : "";
      expect(output).toContain("PR description (untrusted data)");
      expect(output).toContain("Compact output limit reached");
      expect(output).toContain("More feedback is available.");
      expect(Buffer.byteLength(output)).toBeLessThanOrEqual(50 * 1024);
      expect(output.split("\n").length).toBeLessThanOrEqual(2000);
    },
  );
});
