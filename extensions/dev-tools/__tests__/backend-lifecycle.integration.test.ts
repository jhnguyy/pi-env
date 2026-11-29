import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import { Effect, Fiber, Result } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, onTestFinished, vi } from "vitest";

import * as TempDir from "../../../src/testing/temp-dir";
import { resolveNodeCommand } from "../../../src/process/platform";
import { LspBackend, LspBackendErrorKind } from "../backend";
import { LSP_INIT_TIMEOUT_MS, LSP_REQUEST_TIMEOUT_MS } from "../timeouts";

const fixturePath = fileURLToPath(new URL("./controlled-lsp-fixture.ts", import.meta.url));

function testBackend(countFile: string, ...fixtureArgs: string[]): LspBackend {
  return new LspBackend({
    mode: "lsp",
    name: "typescript",
    binaryName: "test-language-server",
    binaryArgs: [],
    launchCommand: resolveNodeCommand(),
    launchArgs: [fixturePath, countFile, ...fixtureArgs],
    extensions: new Map([[".ts", "typescript"]]),
    rootMarkers: [],
    capabilities: {},
    codePrefix: "TS",
    supportsWorkspaceSymbols: true,
  } as any);
}

describe("LspBackend lifecycle", () => {
  it("coalesces a real LSP lifetime, recovers semantic health, releases and restarts cleanly", async () => {
    const root = TempDir.forTestSync("pi-dev-tools-backend-");
    const countFile = join(root, "starts");
    const backend = testBackend(countFile);
    onTestFinished(() => backend.shutdown());
    const uri = "file:///test.ts";

    await Promise.all([backend.ensureStarted(), backend.ensureStarted()]);
    expect(backend.isRunning).toBe(true);
    const firstPids = readFileSync(countFile, "utf8").trim().split("\n").map(Number);
    expect(firstPids).toHaveLength(1);
    const [firstPid] = firstPids;
    expect(firstPid).toBeGreaterThan(0);
    expect(() => process.kill(firstPid, 0)).not.toThrow();

    await backend.lspRequest("fixture/publishDiagnostics", {
      uri,
      diagnostics: [
        {
          range: { start: { line: 4, character: 2 } },
          severity: 1,
          code: 2339,
          message: "Property 'x' does not exist on type 'Y'.",
        },
        {
          range: { start: { line: 7, character: 0 } },
          severity: 2,
          code: 7017,
          message: "Element implicitly has an 'any' type.",
        },
        {
          range: { start: { line: 0, character: 0 } },
          severity: 1,
          code: 2322,
          message: "A".repeat(250),
        },
      ],
    });
    expect(backend.getDiagnostics(uri)).toMatchObject([
      {
        severity: "error",
        code: "TS2339",
        line: 5,
        character: 3,
      },
      {
        severity: "warning",
        code: "TS7017",
        line: 8,
        character: 1,
      },
      {
        severity: "error",
        code: "TS2322",
        line: 1,
        character: 1,
        message: "A".repeat(200) + "…",
      },
    ]);
    expect(backend.getDiagnostics("file:///other.ts")).toEqual([]);

    await expect(backend.lspRequest("textDocument/hover", {})).rejects.toThrow(
      "typescript LSP request failed (-32601): unsupported hover",
    );
    expect(backend.getStatusSnapshot()).toMatchObject({
      semanticAvailable: false,
      semanticFailure: {
        method: "textDocument/hover",
        detail: "typescript LSP request failed (-32601): unsupported hover",
      },
    });
    backend.recordSemanticResult("textDocument/documentSymbol", 1);
    expect(backend.getStatusSnapshot()).toMatchObject({
      semanticAvailable: true,
      lastSemanticRequest: { method: "textDocument/documentSymbol", itemCount: 1 },
    });
    expect(backend.getStatusSnapshot().semanticFailure).toBeUndefined();

    await Promise.all([backend.shutdown(), backend.shutdown()]);
    expect(() => process.kill(firstPid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(backend.isRunning).toBe(false);
    expect(backend.getStatusSnapshot().semanticAvailable).toBe(false);
    expect(backend.getStatusSnapshot().lastSemanticRequest).toBeUndefined();

    await Promise.all([backend.ensureStarted(), backend.ensureStarted()]);
    expect(backend.isRunning).toBe(true);
    const pids = readFileSync(countFile, "utf8").trim().split("\n").map(Number);
    expect(pids).toHaveLength(2);
    expect(pids[1]).toBeGreaterThan(0);
    expect(pids[1]).not.toBe(firstPid);
    expect(() => process.kill(pids[1], 0)).not.toThrow();
    expect(backend.getStatusSnapshot().semanticAvailable).toBe(false);
    expect(backend.getStatusSnapshot().lastSemanticRequest).toBeUndefined();
    expect(backend.getStatusSnapshot().semanticFailure).toBeUndefined();

    await backend.shutdown();
    for (const pid of pids) {
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }
  });

  it.effect("times out a held request and ignores its late reply", () =>
    Effect.gen(function* () {
      const root = TempDir.forTestSync("pi-dev-tools-backend-");
      const backend = testBackend(join(root, "starts"));
      yield* Effect.acquireRelease(
        Effect.promise(() => backend.ensureStarted()),
        () => backend.shutdownEffect(),
      );

      const request = yield* backend
        .lspRequestEffect("fixture/hold", {})
        .pipe(Effect.result, Effect.forkChild);
      yield* Effect.yieldNow;
      const held = yield* backend.lspRequestEffect("fixture/heldCount", {});
      expect(held?.result).toBe(1);
      yield* TestClock.adjust(LSP_REQUEST_TIMEOUT_MS - 1);
      expect(request.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);
      expect(yield* Fiber.join(request)).toEqual(
        Result.fail(
          expect.objectContaining({
            kind: LspBackendErrorKind.Request,
            message: "typescript LSP request timed out: fixture/hold",
          }),
        ),
      );
      expect(backend["pendingLsp"].size).toBe(0);

      const release = yield* backend.lspRequestEffect("fixture/release", {});
      expect(release?.result).toBe("released");
    }),
  );

  it.effect(
    "removes an interrupted wait and fails other pending requests when the server exits",
    () =>
      Effect.gen(function* () {
        const root = TempDir.forTestSync("pi-dev-tools-backend-");
        const backend = testBackend(join(root, "starts"));
        yield* Effect.acquireRelease(
          Effect.promise(() => backend.ensureStarted()),
          () => backend.shutdownEffect(),
        );

        const abandoned = yield* backend
          .lspRequestEffect("fixture/hold", {})
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        expect((yield* backend.lspRequestEffect("fixture/heldCount", {}))?.result).toBe(1);
        yield* Fiber.interrupt(abandoned);
        expect(backend["pendingLsp"].size).toBe(0);

        const active = yield* backend
          .lspRequestEffect("fixture/hold", {})
          .pipe(Effect.result, Effect.forkChild);
        yield* Effect.yieldNow;
        expect((yield* backend.lspRequestEffect("fixture/heldCount", {}))?.result).toBe(2);
        yield* backend.lspRequestEffect("fixture/exit", {}).pipe(Effect.ignore);
        expect(yield* Fiber.join(active)).toEqual(
          Result.fail(
            expect.objectContaining({
              kind: LspBackendErrorKind.ProcessExit,
              message: "typescript LSP exited with code 7",
            }),
          ),
        );
        expect(backend["pendingLsp"].size).toBe(0);
      }),
  );

  it.effect("times out initialization on its own deadline and releases the server", () =>
    Effect.gen(function* () {
      const root = TempDir.forTestSync("pi-dev-tools-backend-");
      const starts = join(root, "starts");
      const receipt = join(root, "initialize-received");
      const backend = testBackend(starts, receipt);
      yield* Effect.addFinalizer(() => backend.shutdownEffect());

      const startup = yield* backend.ensureStartedEffect().pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(() => vi.waitFor(() => expect(existsSync(receipt)).toBe(true)));
      const pid = Number(readFileSync(starts, "utf8").trim());
      yield* TestClock.adjust(LSP_INIT_TIMEOUT_MS - 1);
      expect(startup.pollUnsafe()).toBeUndefined();
      yield* TestClock.adjust(1);

      expect(yield* Fiber.join(startup)).toEqual(
        Result.fail(
          expect.objectContaining({
            kind: LspBackendErrorKind.Initialize,
            message: "typescript LSP initialize timed out",
          }),
        ),
      );
      expect(backend.isRunning).toBe(false);
      expect(backend["pendingLsp"].size).toBe(0);
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    }),
  );

  it("continues shared startup when the first caller stops waiting", async () => {
    const root = TempDir.forTestSync("pi-dev-tools-backend-");
    const starts = join(root, "starts");
    const receipt = join(root, "initialize-received");
    const release = join(root, "release-initialize");
    const backend = testBackend(starts, receipt, release);
    onTestFinished(() => backend.shutdown());

    const first = Effect.runFork(backend.ensureStartedEffect());
    await vi.waitFor(() => expect(existsSync(receipt)).toBe(true));
    const second = Effect.runFork(backend.ensureStartedEffect());
    try {
      await Effect.runPromise(Fiber.interrupt(first));
      writeFileSync(release, "");
      await Effect.runPromise(Fiber.join(second).pipe(Effect.timeout(2_000)));

      const pids = readFileSync(starts, "utf8").trim().split("\n").map(Number);
      expect(pids).toHaveLength(1);
      expect(backend.isRunning).toBe(true);
      await backend.shutdown();
      expect(() => process.kill(pids[0], 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    } finally {
      await Effect.runPromise(Fiber.interrupt(second));
    }
  });

  it("shutdown settles a pending startup and reaps its worker", async () => {
    const root = TempDir.forTestSync("pi-dev-tools-backend-");
    const starts = join(root, "starts");
    const receipt = join(root, "initialize-received");
    const backend = testBackend(starts, receipt);
    onTestFinished(() => backend.shutdown());

    const startup = expect(backend.ensureStarted()).rejects.toThrow("startup cancelled");
    await vi.waitFor(() => expect(existsSync(receipt)).toBe(true));
    const pid = Number(readFileSync(starts, "utf8").trim());
    await backend.shutdown();
    await startup;

    expect(backend.isRunning).toBe(false);
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  });

  it("immediate shutdown rejects startup without reporting a running backend", async () => {
    const backend = new LspBackend({
      mode: "lsp",
      name: "typescript",
      binaryName: "test-language-server",
      binaryArgs: [],
      launchCommand: resolveNodeCommand(),
      launchArgs: ["-e", "setInterval(() => {}, 1000)"],
      extensions: new Map([[".ts", "typescript"]]),
      rootMarkers: [],
      capabilities: {},
      codePrefix: "TS",
      supportsWorkspaceSymbols: true,
    } as any);
    onTestFinished(() => backend.shutdown());

    const startup = expect(backend.ensureStarted()).rejects.toThrow("startup cancelled");
    const shutdown = backend.shutdown();

    await shutdown;
    await startup;
    expect(backend.isRunning).toBe(false);
    await backend.shutdown();
  });
});
