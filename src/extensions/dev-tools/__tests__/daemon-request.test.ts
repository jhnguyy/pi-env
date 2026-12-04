import { beforeEach, describe, expect, it, vi } from "vitest";
import { Effect } from "effect";
import { LspBackendError, LspBackendErrorKind } from "../backend";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import * as TempDir from "../../../packages/test-support/temp-dir";
import { createDaemonRequestExecutor } from "../daemon-request";
import { FileCache } from "../file-cache";
import type { DaemonRequest, DaemonResponse, LspResult } from "../protocol";
import { ControlledBackend } from "./controlled-backend";

function result<A extends LspResult["action"]>(
  response: DaemonResponse,
  action: A,
): Extract<LspResult, { action: A }> {
  expect(response.ok).toBe(true);
  expect(response.result?.action).toBe(action);
  return response.result as Extract<LspResult, { action: A }>;
}

const range = (line = 0) => ({ start: { line, character: 0 }, end: { line, character: 10 } });

describe("parsed daemon requests", () => {
  let root: string;
  let backend: ControlledBackend;
  let execute: ReturnType<typeof createDaemonRequestExecutor>;
  const request = (
    action: DaemonRequest["action"],
    fields: Partial<DaemonRequest> = {},
  ): DaemonRequest => ({
    id: 41,
    action,
    ...fields,
  });
  const position = () => ({ path: join(root, "source.ts"), line: 1, character: 7 });
  const file = (name: string, body = "const value = 1;\n") => {
    const path = join(root, name);
    writeFileSync(path, body);
    return path;
  };

  beforeEach(() => {
    root = TempDir.forTestSync("daemon-request-");
    backend = new ControlledBackend(root);
    execute = createDaemonRequestExecutor({
      backends: [backend],
      fileCache: new FileCache(),
      getIdleMs: () => 123,
    });
  });
  it("returns running status, pid, prior idle time and request ID", async () => {
    const response = await execute(request("status"));
    expect(response.id).toBe(41);
    expect(result(response, "status")).toMatchObject({
      running: true,
      pid: process.pid,
      idleMs: 123,
    });
  });

  it("returns the shutdown acknowledgement without owning cleanup", async () => {
    const response = await execute(request("shutdown"));
    expect(response).toMatchObject({
      id: 41,
      ok: true,
      result: { action: "status", running: false },
    });
    expect(backend.shutdownCalls).toBe(0);
  });

  it("returns error and warning counts from cached diagnostics", async () => {
    const path = file("broken.ts");
    backend.diagnostics.set(pathToFileURL(path).href, [
      { line: 1, character: 7, severity: "error", code: "TS2322", message: "Bad type." },
      { line: 2, character: 1, severity: "warning", code: "TS7017", message: "Warning." },
    ]);
    expect(result(await execute(request("diagnostics", { path })), "diagnostics")).toMatchObject({
      path,
      errorCount: 1,
      warnCount: 1,
      items: [{ code: "TS2322" }, { code: "TS7017" }],
    });
  });

  it("returns no errors when the cache is empty", async () => {
    const path = file("clean.ts");
    expect(result(await execute(request("diagnostics", { path })), "diagnostics")).toMatchObject({
      path,
      errorCount: 0,
      warnCount: 0,
      items: [],
    });
  });

  it("rejects diagnostics without a path", async () => {
    expect(await execute(request("diagnostics"))).toEqual({
      id: 41,
      ok: false,
      error: "path or paths required for diagnostics",
    });
  });

  it("returns ordered mixed bulk diagnostics, deduplicating before open and retaining file errors", async () => {
    const clean = file("clean.ts");
    const broken = file("broken.ts");
    const rejected = file("rejected.ts");
    const missing = join(root, "missing.ts");
    const open = backend.ensureFileEffect.bind(backend);
    vi.spyOn(backend, "ensureFileEffect").mockImplementation((path) =>
      path === rejected
        ? Effect.fail(
            new LspBackendError({
              kind: LspBackendErrorKind.Document,
              message: "document open failed",
            }),
          )
        : open(path),
    );
    backend.diagnostics.set(pathToFileURL(broken).href, [
      { line: 1, character: 7, severity: "error", code: "TS2322", message: "Bad type." },
      { line: 2, character: 1, severity: "warning", code: "TS7017", message: "Warning." },
    ]);

    const response = result(
      await execute(request("diagnostics", { paths: [clean, rejected, broken, clean, missing] })),
      "diagnostics",
    );
    expect(response.files).toMatchObject([
      { path: clean, errorCount: 0, warnCount: 0, items: [] },
      {
        path: broken,
        errorCount: 1,
        warnCount: 1,
        items: [{ code: "TS2322" }, { code: "TS7017" }],
      },
    ]);
    expect(response).toMatchObject({ errorCount: 1, warnCount: 1 });
    expect(response.fileErrors).toEqual([
      `${rejected}: document open failed`,
      `${missing}: File not found: ${missing}`,
    ]);
    expect(backend.opened).toEqual([clean, broken]);
  });

  it("opens bulk diagnostics files at most four at a time before waiting for diagnostics", async () => {
    const paths = Array.from({ length: 5 }, (_, i) => file(`bulk-${i}.ts`));
    const opens = paths.map(() => {
      let resolve!: () => void;
      const promise = new Promise<void>((done) => {
        resolve = done;
      });
      return { promise, resolve };
    });
    let started = 0;
    let completed = 0;
    let peak = 0;
    const open = backend.ensureFileEffect.bind(backend);
    vi.spyOn(backend, "ensureFileEffect").mockImplementation((path) =>
      Effect.gen(function* () {
        started++;
        peak = Math.max(peak, started - completed);
        yield* Effect.promise(() => opens[paths.indexOf(path)].promise);
        const uri = yield* open(path);
        completed++;
        return uri;
      }),
    );
    const completedAtWait: number[] = [];
    vi.spyOn(backend, "waitForDiagnosticsEffect").mockImplementation(() =>
      Effect.sync(() => {
        completedAtWait.push(completed);
      }),
    );

    const pending = execute(request("diagnostics", { paths }));
    try {
      await vi.waitFor(() => expect(started).toBeGreaterThanOrEqual(4));
      opens[3].resolve();
      await vi.waitFor(() => expect(started).toBe(5));
      for (const i of [4, 2, 1, 0]) opens[i].resolve();

      const response = result(await pending, "diagnostics");
      expect(peak).toBe(4);
      expect(completedAtWait).toEqual([5, 5, 5, 5, 5]);
      expect(response.files?.map(({ path }) => path)).toEqual(paths);
    } finally {
      for (const open of opens) open.resolve();
      await pending;
    }
  });

  it("returns hover signature and translates one-based positions", async () => {
    backend.responses.set("textDocument/hover", {
      contents: { kind: "markdown", value: "```typescript\nconst greeting: string\n```" },
    });
    expect(result(await execute(request("hover", position())), "hover").signature).toBe(
      "const greeting: string",
    );
    expect(backend.requests[0]).toEqual({
      method: "textDocument/hover",
      params: {
        textDocument: { uri: pathToFileURL(position().path).href },
        position: { line: 0, character: 6 },
      },
    });
  });

  it.each([
    ["hover", "textDocument/hover", "No hover information at this position"],
    ["definition", "textDocument/definition", "No definition found"],
  ] as const)(
    "records valid empty %s while preserving the public error",
    async (action, method, error) => {
      expect(await execute(request(action, position()))).toEqual({ id: 41, ok: false, error });
      expect(result(await execute(request("status")), "status").semantic.lastRequest).toEqual({
        method,
        itemCount: 0,
      });
    },
  );

  it.each([
    [{ line: undefined }, "path, line, and character required for hover"],
    [{ line: 0 }, "positive integer line and character values required for hover"],
    [{ line: 1.5 }, "positive integer line and character values required for hover"],
  ] as const)(
    "rejects invalid position fields %j before opening a document",
    async (fields, error) => {
      const ensureFile = vi.spyOn(backend, "ensureFileEffect");
      expect(await execute(request("hover", { ...position(), ...fields }))).toEqual({
        id: 41,
        ok: false,
        error,
      });
      expect(ensureFile).not.toHaveBeenCalled();
    },
  );

  it.each(["definition", "implementation"] as const)(
    "returns a %s location with real source body",
    async (action) => {
      const path = file("types.ts", "interface User {\n  name: string;\n  age: number;\n}\n");
      backend.responses.set(`textDocument/${action}`, [
        {
          uri: pathToFileURL(path).href,
          range: { start: { line: 0, character: 0 }, end: { line: 3, character: 1 } },
        },
      ]);
      const response = result(await execute(request(action, position())), action);
      expect(response.locations).toHaveLength(1);
      expect(response.locations[0]).toMatchObject({
        absolutePath: path,
        relativePath: "types.ts",
        line: 1,
        body: "interface User {\n  name: string;\n  age: number;\n}",
      });
    },
  );

  it.each(["definition", "implementation"] as const)(
    "overlaps up to five %s source reads while preserving location order",
    async (action) => {
      const paths = Array.from({ length: 6 }, (_, i) => join(root, `target-${i}.ts`));
      const reads = new Map(
        paths.slice(0, 5).map((path) => {
          let resolve!: (content: string) => void;
          const promise = new Promise<string>((done) => {
            resolve = done;
          });
          return [path, { promise, resolve }] as const;
        }),
      );
      const started: string[] = [];
      const fileCache = new FileCache({
        stat: async () => ({ size: 100 }),
        readFile: async (path) => {
          started.push(path);
          const read = reads.get(path);
          if (!read) throw new Error(`Unexpected source read: ${path}`);
          return read.promise;
        },
      });
      const compatibilityCalls = [vi.spyOn(backend, "ensureFile"), vi.spyOn(backend, "lspRequest")];
      const executeConcurrent = createDaemonRequestExecutor({
        backends: [backend],
        fileCache,
        getIdleMs: () => 0,
      });
      backend.responses.set(
        `textDocument/${action}`,
        paths.map((path) => ({ uri: pathToFileURL(path).href, range: range() })),
      );

      const pending = executeConcurrent(request(action, position()));
      try {
        await vi.waitFor(() => expect(started).toHaveLength(5));
        for (const i of [4, 2, 3, 1, 0]) reads.get(paths[i])!.resolve(`const target${i} = ${i};`);

        const response = result(await pending, action);
        expect(
          response.locations.map(({ absolutePath, body }) => ({ absolutePath, body })),
        ).toEqual(
          paths.slice(0, 5).map((absolutePath, i) => ({
            absolutePath,
            body: `const target${i} = ${i};`,
          })),
        );
        expect(started).toHaveLength(5);
        expect(started).toEqual(expect.arrayContaining(paths.slice(0, 5)));
        for (const call of compatibilityCalls) expect(call).not.toHaveBeenCalled();
        expect(backend.lastSemanticRequest).toEqual({
          method: `textDocument/${action}`,
          itemCount: 5,
        });
      } finally {
        for (const read of reads.values()) read.resolve("");
        await pending;
      }
    },
  );

  it.each(["definition", "implementation"] as const)(
    "preserves %s preparation and LSP failures",
    async (action) => {
      vi.spyOn(backend, "ensureFileEffect").mockReturnValueOnce(
        Effect.fail(
          new LspBackendError({
            kind: LspBackendErrorKind.Document,
            message: "document preparation failed",
          }),
        ),
      );
      expect(await execute(request(action, position()))).toEqual({
        id: 41,
        ok: false,
        error: "document preparation failed",
      });
      backend.failures.set(`textDocument/${action}`, new Error("LSP request failed"));
      expect(await execute(request(action, position()))).toEqual({
        id: 41,
        ok: false,
        error: "LSP request failed",
      });
      backend.failures.clear();
      backend.responses.set(`textDocument/${action}`, [
        {
          uri: pathToFileURL(join(root, "unavailable.ts")).href,
          range: range(),
        },
      ]);
      expect(result(await execute(request(action, position())), action).locations[0].body).toBe("");
    },
  );

  it.each([
    ["incoming-calls", "callHierarchy/incomingCalls", "from"],
    ["outgoing-calls", "callHierarchy/outgoingCalls", "to"],
  ] as const)("routes %s through call hierarchy preparation", async (action, method, peerField) => {
    const path = file("peer.ts", "function peer() {}\n");
    const item = {
      name: "source",
      kind: 12,
      uri: pathToFileURL(position().path).href,
      range: range(),
    };
    backend.responses.set("textDocument/prepareCallHierarchy", [item]);
    backend.responses.set(method, [
      { [peerField]: { name: "peer", kind: 12, uri: pathToFileURL(path).href, range: range() } },
    ]);
    expect(result(await execute(request(action, position())), action)).toMatchObject({
      symbol: "source",
      total: 1,
      truncated: false,
      items: [
        {
          name: "peer",
          kind: "function",
          relativePath: "peer.ts",
          line: 1,
          content: "function peer() {}",
        },
      ],
    });
    expect(backend.requests[1]).toEqual({ method, params: { item } });
  });

  it("distinguishes missing call hierarchy preparation, an empty result, and request failure", async () => {
    const action = "incoming-calls";
    const method = "callHierarchy/incomingCalls";
    const req = request(action, position());

    expect(await execute(req)).toMatchObject({
      ok: false,
      error: "No call hierarchy item at this position",
    });
    expect(backend.requests).toHaveLength(1);

    backend.responses.set("textDocument/prepareCallHierarchy", [{ name: "source" }]);
    backend.responses.set(method, {});
    expect(result(await execute(req), action)).toMatchObject({
      total: 0,
      items: [],
      truncated: false,
    });
    expect(backend.lastSemanticRequest).toEqual({ method, itemCount: 0 });

    backend.failures.set(method, new Error("Call hierarchy request failed"));
    expect(await execute(req)).toMatchObject({ ok: false, error: "Call hierarchy request failed" });
  });

  it("routes rename validation without invoking the backend", async () => {
    expect(await execute(request("rename", position()))).toEqual({
      id: 41,
      ok: false,
      error: "newName required for rename",
    });
    expect(backend.requests).toEqual([]);
  });

  it("returns the first twenty references with source lines in server order", async () => {
    const lines = Array.from({ length: 22 }, (_, i) => `  greet(${i});`);
    const path = file("references.ts", lines.join("\n"));
    const uri = pathToFileURL(path).href;
    const locations = lines.map((_, line) => ({ uri, range: range(line) })).reverse();
    backend.responses.set("textDocument/references", locations);

    const response = result(await execute(request("references", position())), "references");
    expect(backend.requests[0]?.params).toMatchObject({ context: { includeDeclaration: true } });
    expect(response).toMatchObject({ total: 22, truncated: true });
    expect(response.items.map(({ line, content }) => ({ line, content }))).toEqual(
      Array.from({ length: 20 }, (_, i) => ({ line: 22 - i, content: `greet(${21 - i});` })),
    );
  });

  it("returns empty items for no references", async () => {
    expect(result(await execute(request("references", position())), "references")).toMatchObject({
      total: 0,
      items: [],
      truncated: false,
    });
  });

  it("rejects a truthy malformed references result", async () => {
    backend.responses.set("textDocument/references", {});
    expect(await execute(request("references", position()))).toMatchObject({ ok: false });
  });

  it.each([
    ["references", "textDocument/references"],
    ["symbols", "textDocument/documentSymbol"],
  ] as const)(
    "preserves %s request failures instead of returning empty results",
    async (action, method) => {
      const error = `typescript LSP request timed out: ${method}`;
      backend.failures.set(method, new Error(error));
      expect(await execute(request(action, position()))).toEqual({ id: 41, ok: false, error });
    },
  );

  it("returns document symbols with normalized kinds and lines", async () => {
    backend.responses.set("textDocument/documentSymbol", [
      { name: "Foo", kind: 11, range: range(), selectionRange: range() },
      { name: "bar", kind: 12, range: range(1), selectionRange: range(1) },
    ]);
    expect(result(await execute(request("symbols", position())), "symbols").items).toEqual([
      { name: "Foo", kind: "interface", line: 1 },
      { name: "bar", kind: "function", line: 2 },
    ]);
  });

  it("rejects workspace queries when no backend supports them", async () => {
    backend.supportsWorkspaceSymbols = false;
    expect(await execute(request("symbols", { query: "User" }))).toEqual({
      id: 41,
      ok: false,
      error: "No backends support workspace/symbol",
    });
    expect(backend.requests).toEqual([]);
  });

  it("rejects a cold workspace query before a project file opens", async () => {
    backend.projectRoots = [];
    expect(await execute(request("symbols", { query: "User" }))).toEqual({
      id: 41,
      ok: false,
      error: "Workspace symbols require an opened project file. Request document symbols first.",
    });
    expect(backend.requests).toEqual([]);
  });

  it("rejects symbols without a path or query", async () => {
    expect(await execute(request("symbols"))).toEqual({
      id: 41,
      ok: false,
      error: "symbols requires either path or query",
    });
  });

  it("returns unmatched-backend errors and bounds unknown action dispatch", async () => {
    expect(await execute(request("symbols", { path: join(root, "unknown.xyz") }))).toEqual({
      id: 41,
      ok: false,
      error: `No language server configured for: ${join(root, "unknown.xyz")}`,
    });
    for (const action of ["not-an-action", "toString", "__proto__"]) {
      expect(await execute({ id: 42, action } as DaemonRequest)).toEqual({
        id: 42,
        ok: false,
        error: `Unknown action: ${action}`,
      });
    }
  });

  it("translates non-Error dispatch failures to the existing fallback", async () => {
    backend.failures.set("textDocument/references", "not an Error");
    expect(await execute(request("references", position()))).toEqual({
      id: 41,
      ok: false,
      error: "Unknown error",
    });
  });

  it("selects the first matching backend for files and only eligible backends for workspace queries", async () => {
    const bash = new ControlledBackend(join(root, "bash"), "bash", ".sh");
    const duplicate = new ControlledBackend(root);
    duplicate.supportsWorkspaceSymbols = false;
    const cold = new ControlledBackend(root, "cold", ".cold", []);
    const backends = [bash, backend, duplicate, cold];
    const run = createDaemonRequestExecutor({
      backends,
      fileCache: new FileCache(),
      getIdleMs: () => 0,
    });
    backend.responses.set("textDocument/hover", { contents: "TypeScript" });
    expect(result(await run(request("hover", position())), "hover").signature).toBe("TypeScript");
    bash.responses.set("workspace/symbol", [
      {
        name: "shell",
        kind: 12,
        location: { uri: pathToFileURL(join(bash.root, "script.sh")).href, range: range() },
      },
    ]);
    backend.responses.set("workspace/symbol", [
      {
        name: "User",
        kind: 11,
        location: { uri: pathToFileURL(join(root, "types.ts")).href, range: range(2) },
      },
    ]);
    const response = result(await run(request("symbols", { query: "value" })), "symbols");
    expect(response.items).toEqual([
      {
        name: "shell",
        kind: "function",
        line: 1,
        relativePath: "script.sh",
        absolutePath: join(bash.root, "script.sh"),
      },
      {
        name: "User",
        kind: "interface",
        line: 3,
        relativePath: "types.ts",
        absolutePath: join(root, "types.ts"),
      },
    ]);
    expect(bash.requests).toEqual([{ method: "workspace/symbol", params: { query: "value" } }]);
    expect(backend.requests.map(({ method }) => method)).toEqual([
      "textDocument/hover",
      "workspace/symbol",
    ]);
    expect(duplicate.requests).toEqual([]);
    expect(cold.requests).toEqual([]);
  });
});
