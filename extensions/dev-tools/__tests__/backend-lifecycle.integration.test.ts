import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { Cause, Deferred, Effect, Exit, Fiber } from "effect";
import type { ChildProcess } from "node:child_process";
import type { LspMessage } from "../lsp-transport";
import { LspBackendError } from "../backend";

import * as TempDir from "../../../src/testing/temp-dir";
import { resolveNodeCommand } from "../../../src/process/platform";
import { LspBackend } from "../backend";

const fixturePath = fileURLToPath(new URL("./controlled-lsp-fixture.ts", import.meta.url));

function testBackend(countFile: string): LspBackend {
  return new LspBackend({
    mode: "lsp",
    name: "typescript",
    binaryName: "test-language-server",
    binaryArgs: [],
    launchCommand: resolveNodeCommand(),
    launchArgs: [fixturePath, countFile],
    extensions: new Map([[".ts", "typescript"]]),
    rootMarkers: [],
    capabilities: {},
    codePrefix: "TS",
    supportsWorkspaceSymbols: true,
  } as any);
}

// Gate only the handshake; acquisition, transport, and process release remain real.
function gateInitialization(backend: LspBackend) {
  const entered = Deferred.makeUnsafe<void>();
  const release = Deferred.makeUnsafe<void, LspBackendError>();
  const internals = backend as unknown as {
    initializeEffect(generation: number): Effect.Effect<void, LspBackendError>;
    lifecycle: { resource: { process: ChildProcess } };
    pendingLsp: Map<number, { timer: ReturnType<typeof setTimeout> }>;
    sendLsp(message: LspMessage, generation?: number): void;
  };
  const initialize = internals.initializeEffect.bind(backend);
  vi.spyOn(internals, "initializeEffect").mockImplementation((generation) =>
    Deferred.succeed(entered, undefined).pipe(
      Effect.andThen(Deferred.await(release)),
      Effect.andThen(initialize(generation)),
    ),
  );
  return { entered, release, internals };
}

describe("LspBackend lifecycle", () => {
  it("keeps shared startup and its real child alive when the initiating waiter is interrupted", async () => {
    const root = TempDir.forTestSync("pi-dev-tools-backend-");
    const backend = testBackend(join(root, "starts"));
    onTestFinished(() => backend.shutdown());
    const gate = gateInitialization(backend);
    const initiator = Effect.runFork(backend.ensureStartedEffect());
    await Effect.runPromise(Deferred.await(gate.entered));
    const child = gate.internals.lifecycle.resource.process;
    const peer = backend.ensureStarted();

    await Effect.runPromise(Fiber.interrupt(initiator));
    expect(child.exitCode).toBeNull();
    expect(child.signalCode).toBeNull();
    await Effect.runPromise(Deferred.succeed(gate.release, undefined));
    await peer;
    expect(backend.isRunning).toBe(true);
    expect(readFileSync(join(root, "starts"), "utf8").trim().split("\n")).toHaveLength(1);
    await backend.shutdown();
    expect(() => process.kill(child.pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
  });

  it.each(["failure", "defect", "shutdown"] as const)(
    "releases a gated startup child on %s and permits restart",
    async (mode) => {
      const root = TempDir.forTestSync("pi-dev-tools-backend-");
      const backend = testBackend(join(root, "starts"));
      onTestFinished(() => backend.shutdown());
      const gate = gateInitialization(backend);
      const startup = Effect.runPromiseExit(backend.ensureStartedEffect());
      await Effect.runPromise(Deferred.await(gate.entered));
      const peer = Effect.runPromiseExit(backend.ensureStartedEffect());
      const child = gate.internals.lifecycle.resource.process;
      const defect = new Error("handshake defect");
      if (mode === "shutdown") {
        await Promise.all([backend.shutdown(), backend.shutdown()]);
      } else {
        await Effect.runPromise(
          Deferred.done(
            gate.release,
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
      // Shutdown also joins acquisition/finalization, rather than merely rejecting waiters.
      await backend.shutdown();
      expect(() => process.kill(child.pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      expect(gate.internals.pendingLsp.size).toBe(0);
      vi.restoreAllMocks();
      await backend.ensureStarted();
      expect(backend.isRunning).toBe(true);
    },
  );

  it("finishes shared shutdown even when its initiating waiter is interrupted", async () => {
    const root = TempDir.forTestSync("pi-dev-tools-backend-");
    const backend = testBackend(join(root, "starts"));
    onTestFinished(() => backend.shutdown());
    await backend.ensureStarted();
    const entered = Deferred.makeUnsafe<void>();
    const release = Deferred.makeUnsafe<void>();
    const internals = backend as unknown as {
      cleanupResourceEffect(resource: unknown): Effect.Effect<void>;
    };
    const cleanup = internals.cleanupResourceEffect.bind(backend);
    const spy = vi
      .spyOn(internals, "cleanupResourceEffect")
      .mockImplementation((resource) =>
        Deferred.succeed(entered, undefined).pipe(
          Effect.andThen(Deferred.await(release)),
          Effect.andThen(cleanup(resource)),
        ),
      );
    onTestFinished(() => {
      spy.mockRestore();
    });
    const shutdown = Effect.runFork(backend.shutdownEffect());
    await Effect.runPromise(Deferred.await(entered));
    const peer = backend.shutdown();
    const interrupted = Effect.runPromise(Fiber.interrupt(shutdown));
    await Effect.runPromise(Deferred.succeed(release, undefined));
    await Promise.all([interrupted, peer]);
    const pid = Number(readFileSync(join(root, "starts"), "utf8").trim());
    expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
    expect(backend.isRunning).toBe(false);
    spy.mockRestore();
    await backend.ensureStarted();
    expect(backend.isRunning).toBe(true);
  });

  it("immediately releases only an interrupted request's pending entry and native timer", async () => {
    const root = TempDir.forTestSync("pi-dev-tools-backend-");
    const backend = testBackend(join(root, "starts"));
    onTestFinished(() => backend.shutdown());
    const gate = gateInitialization(backend);
    await Effect.runPromise(Deferred.succeed(gate.release, undefined));
    await backend.ensureStarted();
    const sent = Deferred.makeUnsafe<void>();
    const held: LspMessage[] = [];
    const send = gate.internals.sendLsp.bind(backend);
    vi.spyOn(gate.internals, "sendLsp").mockImplementation((message, generation) => {
      if (message.method === "fixture/held") {
        held.push(message);
        if (held.length === 2) Deferred.doneUnsafe(sent, Effect.void);
      } else send(message, generation);
    });
    const clear = vi.spyOn(globalThis, "clearTimeout");
    onTestFinished(() => {
      vi.restoreAllMocks();
    });
    const request = Effect.runFork(backend.lspRequestEffect("fixture/held", {}));
    const peer = Effect.runPromise(backend.lspRequestEffect("fixture/held", {}));
    await Effect.runPromise(Deferred.await(sent));
    const [[id, pending], [peerId]] = [...gate.internals.pendingLsp];
    expect(pending).toBeDefined();
    await Effect.runPromise(Fiber.interrupt(request));
    expect(gate.internals.pendingLsp.has(id)).toBe(false);
    expect(clear).toHaveBeenCalledWith(pending.timer);
    expect(gate.internals.pendingLsp.has(peerId)).toBe(true);
    // Deliver both real responses, including the now-unowned late response.
    for (const message of held) send(message);
    await expect(peer).resolves.toMatchObject({ result: null });
    expect(gate.internals.pendingLsp.size).toBe(0);
    expect(backend.isRunning).toBe(true);
  });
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
