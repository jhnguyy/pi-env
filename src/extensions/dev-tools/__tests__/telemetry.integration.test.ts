import type { ReadableSpan, SpanExporter } from "@opentelemetry/sdk-trace-node";
import { writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { join } from "node:path";
import { Effect } from "effect";
import { describe, expect, it } from "vitest";

import * as TempDir from "../../../packages/test-support/temp-dir";
import { resolveNodeCommand } from "../../../packages/process/platform";
import { createToolingTelemetryRuntime } from "../../../packages/telemetry/tooling";
import { LspBackend } from "../backend";
import { LspDaemon } from "../daemon";
import { parseResponse, serializeRequest } from "../protocol";
import { DevToolsSpanName, withSafeDevToolsSpan } from "../telemetry";

const SIMPLE_LSP = String.raw`
let buffer = Buffer.alloc(0);
function send(message) {
  const body = JSON.stringify(message);
  process.stdout.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
}
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  while (true) {
    const split = buffer.indexOf("\r\n\r\n");
    if (split < 0) return;
    const header = buffer.subarray(0, split).toString("ascii");
    const match = /Content-Length:\s*(\d+)/i.exec(header);
    if (!match) process.exit(2);
    const length = Number(match[1]);
    const end = split + 4 + length;
    if (buffer.length < end) return;
    const message = JSON.parse(buffer.subarray(split + 4, end).toString("utf8"));
    buffer = buffer.subarray(end);
    if (message.id !== undefined) {
      const reply = message.method === "textDocument/implementation"
        ? { error: { code: -32603, message: "native-request-failure-sentinel" } }
        : { result: message.method === "initialize" ? { capabilities: {} } : null };
      send({ jsonrpc: "2.0", id: message.id, ...reply });
    }
    if (message.method === "exit") process.exit(0);
  }
});
`;

async function withCleanup(
  run: () => Promise<void>,
  ...cleanup: (() => Promise<unknown>)[]
): Promise<void> {
  const failures: unknown[] = [];
  try {
    await run();
  } catch (error) {
    failures.push(error);
  }
  for (const release of cleanup) {
    try {
      await release();
    } catch (error) {
      failures.push(error);
    }
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, "Telemetry operation and cleanup failed");
}

function inMemoryExporter(finished: ReadableSpan[]): SpanExporter {
  return {
    export: (spans, callback) => {
      finished.push(...spans);
      callback({ code: 0 });
    },
    forceFlush: async () => {},
    shutdown: async () => {},
  };
}

async function telemetryRuntime(finished: ReadableSpan[]) {
  return Effect.runPromise(
    createToolingTelemetryRuntime({
      env: {
        PI_ENV_TOOLING_OTEL_ENABLED: "true",
        PI_ENV_TOOLING_OTEL_ENDPOINT: "http://collector:4318",
      },
      exporter: inMemoryExporter(finished),
      serviceName: "pi-env-dev-tools-test",
    }),
  );
}

function sendDaemonRequest(
  socketPath: string,
  request: Parameters<typeof serializeRequest>[0] | string,
): Promise<ReturnType<typeof parseResponse>> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("connect", () =>
      socket.write(typeof request === "string" ? request : serializeRequest(request)),
    );
    socket.on("data", (chunk) => {
      buffer += chunk;
      const newline = buffer.indexOf("\n");
      if (newline < 0) return;
      socket.end();
      resolve(parseResponse(buffer.slice(0, newline)));
    });
    socket.on("error", reject);
  });
}

function assertSafeSpans(finished: ReadableSpan[], sentinels: string[]): void {
  const allowed = new Set(["operation", "backend", "action", "method", "outcome", "error_kind"]);
  for (const span of finished) {
    expect(Object.keys(span.attributes).every((key) => allowed.has(key))).toBe(true);
  }
  const exported = JSON.stringify(
    finished.map((span) => ({
      name: span.name,
      attributes: span.attributes,
      events: span.events,
      status: span.status,
    })),
  );
  for (const sentinel of sentinels) expect(exported).not.toContain(sentinel);
}

describe("dev-tools tooling telemetry", () => {
  it("returns the original typed failure without exporting its message", async () => {
    const finished: ReadableSpan[] = [];
    const runtime = await telemetryRuntime(finished);
    const failure = new Error("private-backend-failure-sentinel");

    await withCleanup(
      async () => {
        const operation = withSafeDevToolsSpan(
          runtime.diagnostics,
          DevToolsSpanName.BackendRequest,
          { operation: "request" },
          Effect.fail(failure),
          () => "backend_error",
        );
        const result = await Effect.runPromise(Effect.result(runtime.provide(operation)));
        expect(result._tag === "Failure" && result.failure).toBe(failure);
      },
      () => Effect.runPromise(runtime.disposeEffect),
    );

    expect(finished).toHaveLength(1);
    expect(finished[0]?.attributes).toEqual({
      operation: "request",
      outcome: "failure",
      error_kind: "backend_error",
    });
    assertSafeSpans(finished, [failure.message]);
  });

  it("emits backend lifecycle fields and excludes supplied path and parameter sentinels", async () => {
    const root = TempDir.forTestSync("dev-tools-secret-path-");
    const pathSentinel = join(root, "private-file.ts");
    const paramsSentinel = "private-request-params";
    const finished: ReadableSpan[] = [];
    const runtime = await telemetryRuntime(finished);
    const backend = new LspBackend(
      {
        mode: "lsp",
        name: "typescript",
        binaryName: "test-language-server",
        binaryArgs: [],
        launchCommand: resolveNodeCommand(),
        launchArgs: ["-e", SIMPLE_LSP],
        extensions: new Map([[".ts", "typescript"]]),
        rootMarkers: [],
        capabilities: {},
        codePrefix: "TS",
        supportsWorkspaceSymbols: true,
      } as any,
      runtime,
    );

    await withCleanup(
      async () => {
        await backend.ensureStarted();
        await backend.lspRequest("textDocument/hover", {
          textDocument: { uri: `file://${pathSentinel}` },
          sentinel: paramsSentinel,
        });
      },
      () => backend.shutdown(),
      () => Effect.runPromise(runtime.disposeEffect),
    );

    expect(finished.map((span) => span.name)).toEqual(
      expect.arrayContaining([
        DevToolsSpanName.BackendStartup,
        DevToolsSpanName.BackendInitialize,
        DevToolsSpanName.BackendRequest,
        DevToolsSpanName.BackendShutdown,
      ]),
    );
    expect(
      finished.find((span) => span.name === DevToolsSpanName.BackendRequest)?.attributes,
    ).toMatchObject({
      operation: "request",
      backend: "typescript",
      method: "textDocument/hover",
      outcome: "success",
    });
    assertSafeSpans(finished, [root, pathSentinel, paramsSentinel, "file://"]);
  });

  it("emits daemon outcome and parent fields and excludes supplied sentinels", async () => {
    const root = TempDir.forTestSync("dev-tools-daemon-otel-");
    const socketPath = join(root, "daemon.sock");
    const pidPath = join(root, "daemon.pid");
    const privateFile = join(root, "private-file.ts");
    writeFileSync(privateFile, "const value = 1;\n");
    const finished: ReadableSpan[] = [];
    const runtime = await telemetryRuntime(finished);
    const backend = new LspBackend(
      {
        mode: "lsp",
        name: "typescript",
        binaryName: "test-language-server",
        binaryArgs: [],
        launchCommand: resolveNodeCommand(),
        launchArgs: ["-e", SIMPLE_LSP],
        extensions: new Map([[".ts", "typescript"]]),
        rootMarkers: [],
        capabilities: {},
        codePrefix: "TS",
        supportsWorkspaceSymbols: true,
      } as any,
      runtime,
    );
    const daemon = new LspDaemon(socketPath, pidPath, 60_000, runtime, { backends: [backend] });

    const unknownAction = "private-unbounded-action";
    await withCleanup(
      async () => {
        await daemon.start();
        const response = await sendDaemonRequest(socketPath, {
          id: 1,
          action: "hover",
          path: privateFile,
          line: 1,
          character: 1,
        });
        expect(response).toMatchObject({ id: 1, ok: false });
        for (const action of ["definition", "implementation"] as const) {
          expect(
            await sendDaemonRequest(socketPath, {
              id: 5,
              action,
              path: privateFile,
              line: 1,
              character: 1,
            }),
          ).toMatchObject({ id: 5, ok: false });
        }
        const unknown = await sendDaemonRequest(socketPath, {
          id: 2,
          action: unknownAction,
        } as any);
        expect(unknown).toMatchObject({ id: 2, ok: false });
        expect(
          await sendDaemonRequest(socketPath, {
            id: 3,
            action: "diagnostics",
            path: join(root, "missing.ts"),
          }),
        ).toMatchObject({ id: 3, ok: false, error: expect.stringContaining("File not found") });
        expect(
          await sendDaemonRequest(socketPath, {
            id: 4,
            action: "status",
          }),
        ).toMatchObject({ id: 4, ok: true });
        expect(await sendDaemonRequest(socketPath, "{invalid json}\n")).toEqual({
          id: 0,
          ok: false,
          error: "Invalid request JSON",
        });
      },
      () => daemon.shutdown(),
    );

    const hoverDaemonSpan = finished.find(
      (span) => span.name === DevToolsSpanName.DaemonRequest && span.attributes.action === "hover",
    );
    const backendSpan = finished.find((span) => span.name === DevToolsSpanName.BackendRequest);
    expect(hoverDaemonSpan?.attributes).toMatchObject({
      operation: "daemon_request",
      action: "hover",
      outcome: "failure",
      error_kind: "response",
    });
    expect(backendSpan?.parentSpanContext?.spanId).toBe(hoverDaemonSpan?.spanContext().spanId);
    for (const action of ["definition", "implementation"] as const) {
      const parent = finished.find(
        (span) => span.name === DevToolsSpanName.DaemonRequest && span.attributes.action === action,
      );
      const child = finished.find(
        (span) =>
          span.name === DevToolsSpanName.BackendRequest &&
          span.attributes.method === `textDocument/${action}`,
      );
      expect(child?.parentSpanContext?.spanId).toBe(parent?.spanContext().spanId);
      expect(parent?.attributes).toMatchObject({
        outcome: "failure",
        error_kind: action === "definition" ? "response" : "dispatch",
      });
    }
    expect(
      finished.find(
        (span) =>
          span.name === DevToolsSpanName.DaemonRequest && span.attributes.action === "unknown",
      )?.attributes,
    ).toMatchObject({
      outcome: "failure",
      error_kind: "response",
    });
    const requestSpans = finished.filter((span) => span.name === DevToolsSpanName.DaemonRequest);
    expect(requestSpans).toHaveLength(6);
    expect(
      requestSpans.find((span) => span.attributes.action === "diagnostics")?.attributes,
    ).toMatchObject({
      outcome: "failure",
      error_kind: "dispatch",
    });
    expect(
      requestSpans.find((span) => span.attributes.action === "status")?.attributes,
    ).toMatchObject({
      outcome: "success",
    });
    assertSafeSpans(finished, [
      root,
      socketPath,
      pidPath,
      privateFile,
      unknownAction,
      "native-request-failure-sentinel",
    ]);
  });
});
