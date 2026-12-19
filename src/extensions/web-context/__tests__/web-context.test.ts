import "../../../packages/pi/test-support/tui-setup";
import { componentText, expansionHints } from "../../../packages/pi/test-support/rendering";
import { Effect, Fiber } from "effect";
import { describe, expect, it, vi } from "vitest";
import webContextExtension from "../index";
import {
  createWebFetchContract,
  DEFAULT_MAX_RESPONSE_BYTES,
  WebFetchFailureKind,
  WebFetchMode,
  fetchWebText,
  fetchWebTextEffect,
  type WebFetch,
} from "../contract";
const mockTheme = {
  fg: (_color: string, text: string) => text,
  bold: (text: string) => text,
};

function stalledResponse() {
  let bodyStarted!: () => void;
  const started = new Promise<void>((resolve) => {
    bodyStarted = resolve;
  });
  let bodyCancelled!: () => void;
  const cancelled = new Promise<void>((resolve) => {
    bodyCancelled = resolve;
  });
  const body = new ReadableStream<Uint8Array>(
    {
      pull() {
        bodyStarted();
      },
      async cancel() {
        await Promise.resolve();
        bodyCancelled();
      },
    },
    { highWaterMark: 0 },
  );
  const response = new Response(body);
  return { body, started, cancelled, fetch: async () => response };
}

function registeredWebFetchTool() {
  const registerTool = vi.fn();
  webContextExtension({
    on: vi.fn(),
    registerTool,
    events: { emit: vi.fn(), on: vi.fn() },
  } as never);
  return registerTool.mock.calls.map(([tool]) => tool).find((tool) => tool.name === "web_fetch");
}

function webFetchToolResult() {
  const hiddenTail = "end of fetched output";
  const body = `Fetched body ${"full output ".repeat(200)}${hiddenTail}`;
  return {
    body,
    hiddenTail,
    result: {
      content: [
        {
          type: "text",
          text: `URL: https://example.com/\nStatus: 200\nContent-Type: text/html\nMode: text\nRaw-Bytes: 8192\nOutput-Bytes: 4096\nTruncated: false\n\n${body}`,
        },
      ],
      details: {
        text: body,
        url: "https://example.com/",
        status: 200,
        contentType: "text/html; charset=utf-8",
        truncated: false,
        mode: WebFetchMode.Text,
        rawBytes: 8192,
        outputBytes: 4096,
      },
    },
  };
}

describe("web fetch", () => {
  it("shows the requested URL in the compact call", () => {
    const tool = registeredWebFetchTool();

    const call = componentText(
      tool.renderCall({ url: "https://example.com/docs?q=pi" }, mockTheme),
    );

    expect(call).toContain("web_fetch");
    expect(call).toContain("https://example.com/docs?q=pi");
  });

  it("shows a bounded fetched-output preview until the user expands it", () => {
    const tool = registeredWebFetchTool();
    const { hiddenTail, result } = webFetchToolResult();

    const collapsed = componentText(
      tool.renderResult(result, { expanded: false }, mockTheme, expansionHints),
      120,
    );

    expect(collapsed).toContain("HTTP 200");
    expect(collapsed).toContain("text/html");
    expect(collapsed).toContain("Fetched body");
    expect(collapsed).not.toContain(hiddenTail);
  });

  it("reveals the full fetched output when expanded", () => {
    const tool = registeredWebFetchTool();
    const { body, result } = webFetchToolResult();

    const expanded = componentText(
      tool.renderResult(result, { expanded: true }, mockTheme, expansionHints),
      4096,
    );

    expect(expanded).toContain(body);
    expect(expanded).toContain("URL: https://example.com/");
  });

  it("keeps request failures visible in the Coding Agent result", async () => {
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("fixture unavailable"));
    try {
      const tool = registeredWebFetchTool();
      const url = "https://example.test/docs";
      const result = await tool.execute("call", { url }, undefined, undefined, { cwd: "." });
      expect(fetch.mock.calls[0]?.[0]).toEqual(new URL(url));
      expect(result).toMatchObject({
        content: [
          {
            type: "text",
            text: "Could not fetch URL: Web fetch request failed: fixture unavailable",
          },
        ],
        details: { url, error: "Web fetch request failed: fixture unavailable" },
        isError: true,
      });
      const collapsed = componentText(
        tool.renderResult(result, { expanded: false }, mockTheme, expansionHints),
      );
      expect(collapsed).toContain("fixture unavailable");
    } finally {
      fetch.mockRestore();
    }
  });

  it.each([
    { mode: "raw", text: "<title>Fixture</title><p>body</p>" },
    { mode: "metadata", text: "# Fixture" },
    { mode: "unknown", text: "Fixture body" },
  ])("returns $mode output", async ({ mode, text }) => {
    const tool = createWebFetchContract(
      async () =>
        new Response("<title>Fixture</title><p>body</p>", {
          headers: { "content-type": "text/html" },
        }),
    );

    const result = await tool.execute({ url: "https://example.test/", mode }, { cwd: "." });
    expect(result.details.text).toBe(text);
  });

  it.each([
    { contentType: "application/json; charset=utf-8", params: {} },
    { contentType: "application/problem+json", params: { mode: "metadata" } },
    { contentType: "text/plain", params: { mode: "metadata" } },
  ])("preserves the JSON response text for $contentType", async ({ contentType, params }) => {
    const body = '{"id":9007199254740993,"amount":1e400,"label":"a  b"}';
    const tool = createWebFetchContract(
      async () => new Response(body, { headers: { "content-type": contentType } }),
    );

    const result = await tool.execute({ url: "https://example.test/", ...params }, { cwd: "." });
    expect(result.details).toMatchObject({ text: body, truncated: false });
  });

  it("limits extracted text by UTF-8 bytes without splitting a code point", async () => {
    const tool = createWebFetchContract(
      async () => new Response("<p>ééZ</p>", { headers: { "content-type": "text/html" } }),
    );

    const result = await tool.execute({ url: "https://example.test/", maxBytes: 3 }, { cwd: "." });
    expect(result.details).toMatchObject({ text: "é", outputBytes: 2, truncated: true });
    const output = result.content[0];
    expect(output).toMatchObject({ type: "text" });
    if (output.type === "text") {
      expect(output.text).toContain("Output-Bytes: 2");
      expect(output.text).toContain("Truncated: true");
    }
  });

  it("extracts compact text from HTML by default", async () => {
    const injectedFetch: WebFetch = async () =>
      new Response(
        "<html><head><style>.x{}</style><script>noise()</script><title>T</title></head><body><nav>skip</nav><main><h1>Hello</h1><p>Useful <b>text</b>.</p></main></body></html>",
        {
          headers: { "content-type": "text/html" },
        },
      );

    const result = await Effect.runPromise(
      fetchWebTextEffect("https://example.com", {}, { fetch: injectedFetch }),
    );
    expect(result.text).toContain("Hello");
    expect(result.text).toContain("Useful text.");
    expect(result.text).not.toContain("noise");
    expect(result.text).not.toContain("skip");
  });

  it("preserves HTTP status responses without failing", async () => {
    const injectedFetch: WebFetch = async () =>
      new Response("missing", { status: 404, headers: { "content-type": "text/plain" } });

    const result = await Effect.runPromise(
      fetchWebTextEffect("https://example.com/missing", {}, { fetch: injectedFetch }),
    );
    expect(result.status).toBe(404);
    expect(result.text).toBe("missing");
  });

  it("rejects unsupported URLs before calling the transport", async () => {
    const fetch = vi.fn();
    const result = await Effect.runPromise(
      Effect.result(fetchWebTextEffect("file:///tmp/example.html", {}, { fetch })),
    );

    expect(fetch).not.toHaveBeenCalled();
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure._tag).toBe("WebFetchFailure");
      expect(result.failure.kind).toBe(WebFetchFailureKind.Url);
      expect(result.failure.message).toContain("Invalid web URL: Unsupported URL protocol: file:");
    }
  });

  it("returns typed request failures through the Effect seam", async () => {
    const injectedFetch: WebFetch = async () => {
      throw new TypeError("socket closed");
    };

    const result = await Effect.runPromise(
      Effect.result(fetchWebTextEffect("https://example.com", {}, { fetch: injectedFetch })),
    );
    expect(result._tag).toBe("Failure");
    if (result._tag === "Failure") {
      expect(result.failure.kind).toBe(WebFetchFailureKind.Request);
      expect(result.failure.message).toBe("Web fetch request failed: socket closed");
    }
  });

  it("preserves a stream read failure and releases the reader", async () => {
    const cause = new Error("stream read failed");
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.error(cause);
      },
    });
    await expect(
      fetchWebText(
        "https://example.com",
        {},
        {
          fetch: async () => new Response(body),
        },
      ),
    ).rejects.toMatchObject({
      _tag: "WebFetchFailure",
      kind: WebFetchFailureKind.Body,
      message: "Web fetch body read failed: stream read failed",
      cause,
    });
    expect(body.locked).toBe(false);
  });

  it("passes contract cancellation to the transport and rejects with a typed failure", async () => {
    const controller = new AbortController();
    let listenerReady!: () => void;
    const ready = new Promise<void>((resolve) => {
      listenerReady = resolve;
    });
    const injectedFetch: WebFetch = (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        listenerReady();
      });
    };
    const promise = createWebFetchContract(injectedFetch).execute(
      { url: "https://example.com" },
      { cwd: ".", signal: controller.signal },
    );

    await ready;
    controller.abort(new Error("caller aborted"));
    await expect(promise).rejects.toMatchObject({
      _tag: "WebFetchFailure",
      kind: WebFetchFailureKind.Request,
      message: "Web fetch request failed: caller aborted",
    });
  });

  it.each([
    [new Error("caller aborted body"), "caller aborted body"],
    [false, "false"],
  ])("cancels a response body stream with reason %s after headers", async (reason, message) => {
    const controller = new AbortController();
    const { body, started, cancelled, fetch } = stalledResponse();
    const promise = fetchWebText("https://example.com", {}, { fetch, signal: controller.signal });
    promise.catch(() => undefined);

    await started;
    controller.abort(reason);
    await expect(cancelled).resolves.toBeUndefined();
    await expect(promise).rejects.toMatchObject({
      kind: WebFetchFailureKind.Body,
      message: `Web fetch body read failed: ${message}`,
      cause: reason,
    });
    expect(body.locked).toBe(false);
  });

  it("cancels a response body stream on direct Effect interruption after headers", async () => {
    const { body, started, cancelled, fetch } = stalledResponse();
    const fiber = Effect.runFork(fetchWebTextEffect("https://example.com", {}, { fetch }));

    await started;
    await Effect.runPromise(Fiber.interrupt(fiber));
    await expect(cancelled).resolves.toBeUndefined();
    await vi.waitFor(() => expect(body.locked).toBe(false));
  });

  it("cancels the response stream once the raw response body ceiling is exceeded", async () => {
    let chunksEmitted = 0;
    let bodyCancelled!: () => void;
    const cancelled = new Promise<void>((resolve) => {
      bodyCancelled = resolve;
    });
    const chunk = new TextEncoder().encode("a".repeat(40));
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          chunksEmitted++;
          controller.enqueue(chunk);
        },
        cancel() {
          bodyCancelled();
        },
      },
      { highWaterMark: 0 },
    );
    const result = await fetchWebText(
      "https://example.com/huge",
      { mode: WebFetchMode.Raw, maxResponseBytes: 100 },
      { fetch: async () => new Response(body, { headers: { "content-type": "text/plain" } }) },
    );

    await expect(cancelled).resolves.toBeUndefined();
    expect(chunksEmitted).toBe(3);
    expect(result.rawBytes).toBe(100);
    expect(result.outputBytes).toBe(100);
    expect(result.truncated).toBe(true);
    expect(result.text).toBe("a".repeat(100));
    expect(body.locked).toBe(false);
  });

  it.each([Number.NaN, 0, -10, Number.POSITIVE_INFINITY])(
    "falls back to the default response ceiling when maxResponseBytes is %s",
    async (invalidCeiling) => {
      let chunksEmitted = 0;
      let bodyCancelled!: () => void;
      const cancelled = new Promise<void>((resolve) => {
        bodyCancelled = resolve;
      });
      const chunk = new Uint8Array(1024 * 1024).fill(97);
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            chunksEmitted++;
            controller.enqueue(chunk);
          },
          cancel() {
            bodyCancelled();
          },
        },
        { highWaterMark: 0 },
      );

      const result = await fetchWebText(
        "https://example.com/huge-default",
        { mode: WebFetchMode.Raw, maxBytes: 128, maxResponseBytes: invalidCeiling },
        { fetch: async () => new Response(body, { headers: { "content-type": "text/plain" } }) },
      );

      await expect(cancelled).resolves.toBeUndefined();
      expect(chunksEmitted).toBe(6);
      expect(result.rawBytes).toBe(DEFAULT_MAX_RESPONSE_BYTES);
      expect(result.truncated).toBe(true);
      expect(body.locked).toBe(false);
    },
  );

  it("clips bodyless arrayBuffer responses to the raw response ceiling", async () => {
    const oversized = new TextEncoder().encode("b".repeat(120)).buffer;
    const result = await fetchWebText(
      "https://example.com/buffered",
      { mode: WebFetchMode.Raw, maxResponseBytes: 50 },
      {
        fetch: async () => ({
          headers: new Headers({ "content-type": "text/plain" }),
          status: 200,
          url: "https://example.com/buffered",
          body: null,
          arrayBuffer: async () => oversized,
        }),
      },
    );

    expect(result.rawBytes).toBe(50);
    expect(result.outputBytes).toBe(50);
    expect(result.truncated).toBe(true);
    expect(result.text).toBe("b".repeat(50));
  });

  it("preserves out-of-range numeric HTML entities without throwing", async () => {
    const html =
      "<title>Title &#x110000; &#65;</title><p>Valid &#x1f600; invalid &#99999999999999999999999999999999; &#xFFFFFFFF;</p>";
    const fetch: WebFetch = async () =>
      new Response(html, { headers: { "content-type": "text/html" } });

    const textResult = await fetchWebText("https://example.com/entities", {}, { fetch });
    expect(textResult.text).toContain("Valid 😀 invalid");
    expect(textResult.text).toContain("&#99999999999999999999999999999999;");
    expect(textResult.text).toContain("&#xFFFFFFFF;");

    const metadataResult = await fetchWebText(
      "https://example.com/entities",
      { mode: WebFetchMode.Metadata },
      { fetch },
    );
    expect(metadataResult.text).toBe("# Title &#x110000; A");
  });
});
