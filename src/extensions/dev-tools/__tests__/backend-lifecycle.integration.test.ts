import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { it } from "@effect/vitest";
import { Cause, Deferred, Effect, Exit, Fiber, Result, Scope } from "effect";
import { TestClock } from "effect/testing";
import { describe, expect, onTestFinished, vi } from "vitest";

import * as TempDir from "../../../packages/test-support/temp-dir";
import { resolveNodeCommand } from "../../../packages/process/platform";
import { LspBackend, LspBackendError, LspBackendErrorKind } from "../backend";
import { LSP_INIT_TIMEOUT_MS, LSP_REQUEST_TIMEOUT_MS } from "../timeouts";

const fixturePath = fileURLToPath(new URL("./controlled-lsp-fixture.ts", import.meta.url));

function fixture(holdInitialize = false) {
  const root = TempDir.forTestSync("pi-dev-tools-backend-");
  const countFile = join(root, "starts");
  const receipt = join(root, "initialize-received");
  const cleanups: (() => Promise<unknown>)[] = [];
  const backend = new LspBackend({
    name: "typescript",
    binaryName: "test-language-server",
    binaryArgs: [],
    launchCommand: resolveNodeCommand(),
    launchArgs: holdInitialize ? [fixturePath, countFile, receipt] : [fixturePath, countFile],
    extensions: new Map([[".ts", "typescript"]]),
    rootMarkers: [],
    capabilities: {},
    codePrefix: "TS",
    supportsWorkspaceSymbols: true,
  });
  const release = () => backend["sendLsp"]({ jsonrpc: "2.0", method: "fixture/release" });
  const initializeReceived = () => vi.waitFor(() => expect(existsSync(receipt)).toBe(true));
  onTestFinished(async () => {
    const results = await Promise.allSettled(
      [...cleanups, async () => release()].map(async (cleanup) => cleanup()),
    );
    const state = backend["lifecycle"];
    const child = "resource" in state ? state.resource.process : undefined;
    try {
      // Use the owned handle, not PIDs left by earlier fixture generations.
      if (child && child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
        await vi.waitFor(() =>
          expect(child.exitCode !== null || child.signalCode !== null).toBe(true),
        );
      }
    } catch (reason) {
      results.push({ status: "rejected", reason });
    }
    results.push(...(await Promise.allSettled([backend.shutdown()])));
    const errors = results
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason);
    if (errors.length) throw new AggregateError(errors, "LSP fixture cleanup failed");
  });
  return { backend, countFile, initializeReceived, release, cleanups };
}

function expectDead(pid: number) {
  expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
}

// Local injection is needed for typed startup failure and defects, not transport timing.
function gateInitialization(backend: LspBackend, cleanups: (() => Promise<unknown>)[]) {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void, LspBackendError>();
  const initialize = backend["initializeEffect"].bind(backend);
  backend["initializeEffect"] = (generation) =>
    Deferred.succeed(entered, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.andThen(initialize(generation)),
    );
  const restore = () => {
    backend["initializeEffect"] = initialize;
  };
  cleanups.push(async () => {
    await Effect.runPromise(Deferred.succeed(release, undefined));
    restore();
  });
  return { entered, release, restore };
}

describe("LspBackend lifecycle", () => {
  it("keeps shared startup and its real child alive when the initiating waiter is interrupted", async () => {
    const { backend, countFile, initializeReceived, release } = fixture(true);
    const initiator = Effect.runFork(backend.ensureStartedEffect());
    await initializeReceived();
    const state = backend["lifecycle"];
    if (state._tag !== "starting" || !state.resource.process)
      throw new Error("missing startup child");
    const child = state.resource.process;
    const peer = backend.ensureStarted();

    await Effect.runPromise(Fiber.interrupt(initiator));
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    release();
    await peer;
    expect(backend.isRunning).toBe(true);
    expect(readFileSync(countFile, "utf8").trim().split("\n")).toHaveLength(1);
    await backend.shutdown();
    expectDead(child.pid!);
  });

  it.each(["failure", "defect", "shutdown"] as const)(
    "releases a gated startup child on %s before settling startup waiters",
    async (mode) => {
      const { backend, initializeReceived, cleanups } = fixture(mode === "shutdown");
      const gate = mode === "shutdown" ? undefined : gateInitialization(backend, cleanups);
      const startup = Effect.runPromiseExit(backend.ensureStartedEffect());
      if (gate) await Effect.runPromise(Deferred.await(gate.entered));
      else await initializeReceived();
      const peer = Effect.runPromiseExit(backend.ensureStartedEffect());
      const state = backend["lifecycle"];
      if (state._tag !== "starting" || !state.resource.process)
        throw new Error("missing startup child");
      const child = state.resource.process;
      const defect = new Error("handshake defect");
      if (mode === "shutdown") {
        await Promise.all([backend.shutdown(), backend.shutdown()]);
      } else {
        await Effect.runPromise(
          Deferred.done(
            gate!.release,
            mode === "failure"
              ? Exit.fail(new LspBackendError({ kind: "initialize", message: "handshake failed" }))
              : Exit.die(defect),
          ),
        );
      }
      for (const result of await Promise.all([startup, peer])) {
        expect(Exit.isFailure(result)).toBe(true);
        if (Exit.isFailure(result)) {
          expect(Cause.squash(result.cause)).toEqual(
            mode === "defect"
              ? defect
              : expect.objectContaining({ kind: mode === "shutdown" ? "cancelled" : "initialize" }),
          );
        }
      }
      expectDead(child.pid!);
      expect(backend.isRunning).toBe(false);
      if (mode === "defect") {
        gate!.restore();
        await backend.ensureStarted();
        expect(backend.isRunning).toBe(true);
      }
    },
  );

  it("finishes shared shutdown even when its initiating waiter is interrupted", async () => {
    const { backend, countFile, cleanups } = fixture();
    await backend.ensureStarted();
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    cleanups.push(() => Effect.runPromise(Deferred.succeed(release, undefined)));
    const state = backend["lifecycle"];
    if (state._tag !== "running" || !state.resource.scope) throw new Error("missing running scope");
    await Effect.runPromise(
      Scope.addFinalizer(
        state.resource.scope,
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(release))),
      ),
    );
    const shutdown = Effect.runFork(backend.shutdownEffect());
    await Effect.runPromise(Deferred.await(entered));
    const peer = backend.shutdown();
    const interrupted = Effect.runPromise(Fiber.interrupt(shutdown));
    await Effect.runPromise(Deferred.succeed(release, undefined));
    await Promise.all([interrupted, peer]);
    expectDead(Number(readFileSync(countFile, "utf8").trim()));
    expect(backend.isRunning).toBe(false);
  });

  it.each(["shutdown", "process exit"] as const)(
    "settles shutdown waiters with a scope cleanup defect after %s",
    async (mode) => {
      const { backend, countFile, cleanups } = fixture();
      await backend.ensureStarted();
      const state = backend["lifecycle"];
      if (state._tag !== "running" || !state.resource.scope)
        throw new Error("missing running scope");
      const entered = Deferred.makeUnsafe<void>();
      const release = Deferred.makeUnsafe<void>();
      const defect = new Error("scope cleanup defect");
      cleanups.push(() => Effect.runPromise(Deferred.succeed(release, undefined)));
      await Effect.runPromise(
        Scope.addFinalizer(
          state.resource.scope,
          Deferred.succeed(entered, undefined).pipe(
            Effect.andThen(Deferred.await(release)),
            Effect.andThen(Effect.die(defect)),
          ),
        ),
      );
      const owner = mode === "shutdown" ? Effect.runFork(backend.shutdownEffect()) : undefined;
      if (mode === "process exit") state.resource.process!.kill("SIGKILL");
      await Effect.runPromise(Deferred.await(entered));
      const waiters = [
        Effect.runFork(backend.shutdownEffect()),
        Effect.runFork(backend.shutdownEffect()),
      ];
      for (const waiter of waiters) expect(waiter.pollUnsafe()).toBeUndefined();
      await Effect.runPromise(Deferred.succeed(release, undefined));
      for (const fiber of owner ? [owner, ...waiters] : waiters) {
        const result = await Effect.runPromise(Fiber.await(fiber));
        expect(Exit.isFailure(result)).toBe(true);
        if (Exit.isFailure(result)) expect(Cause.squash(result.cause)).toBe(defect);
      }
      expectDead(Number(readFileSync(countFile, "utf8").trim()));
      expect(backend.isRunning).toBe(false);
      if (mode === "process exit") {
        await backend.ensureStarted();
        expect(backend.isRunning).toBe(true);
      }
    },
  );

  it("coalesces a real LSP lifetime, recovers semantic health, releases and restarts cleanly", async () => {
    const { backend, countFile } = fixture();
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
      const { backend } = fixture();
      yield* backend.ensureStartedEffect();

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
        const { backend } = fixture();
        yield* backend.ensureStartedEffect();

        const abandoned = yield* backend
          .lspRequestEffect("fixture/hold", {})
          .pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        expect((yield* backend.lspRequestEffect("fixture/heldCount", {}))?.result).toBe(1);
        const active = yield* backend
          .lspRequestEffect("fixture/hold", {})
          .pipe(Effect.result, Effect.forkChild);
        yield* Effect.yieldNow;
        expect((yield* backend.lspRequestEffect("fixture/heldCount", {}))?.result).toBe(2);
        yield* Fiber.interrupt(abandoned);
        expect(backend["pendingLsp"].size).toBe(1);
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
      const { backend, countFile, initializeReceived } = fixture(true);
      const startup = yield* backend.ensureStartedEffect().pipe(Effect.result, Effect.forkChild);
      yield* Effect.promise(initializeReceived);
      const pid = Number(readFileSync(countFile, "utf8").trim());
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

  it("immediate shutdown rejects startup without reporting a running backend", async () => {
    const { backend } = fixture();

    const startup = expect(backend.ensureStarted()).rejects.toThrow("startup cancelled");
    const shutdown = backend.shutdown();

    await shutdown;
    await startup;
    expect(backend.isRunning).toBe(false);
    await backend.shutdown();
  });
});
