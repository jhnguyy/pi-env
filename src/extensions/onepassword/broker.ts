import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { constants as osConstants, tmpdir } from "node:os";
import { join } from "node:path";
import { BrokerEnv, encodeFrame, FrameType, type BrokerRequest } from "./protocol";

const MAX_REQUEST_BYTES = 1024 * 1024;
const RUN_TIMEOUT_MS = 5 * 60_000;

/** Read-only `op` commands the broker runs; anything else keeps op's own per-process authorization. */
const BROKERED = new Set([
  "read",
  "inject",
  "whoami",
  "item get",
  "item list",
  "vault get",
  "vault list",
  "document get",
]);

export function isBrokeredCommand(args: readonly string[]): boolean {
  const [first = "", second = ""] = args;
  return BROKERED.has(first) || BROKERED.has(`${first} ${second}`);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Commands without a controlling terminal (Pi's detached bash children) go to the broker;
 * anything that can open /dev/tty already shares the terminal authorization and runs op directly.
 */
function shimScript(realOp: string, node: string, client: string): string {
  const cases = [...BROKERED].map((command) =>
    command.includes(" ") ? `"${command}"` : `"${command} "*`,
  );
  return `#!/bin/sh
if [ -n "$${BrokerEnv.Socket}" ] && ! (: </dev/tty) 2>/dev/null; then
  case "$1 $2" in
    ${cases.join("|")}) exec ${shellQuote(node)} ${shellQuote(client)} "$@" ;;
  esac
fi
exec ${shellQuote(realOp)} "$@"
`;
}

export interface BrokerOptions {
  readonly realOp: string;
  readonly node: string;
  readonly client: string;
}

export interface Broker {
  readonly shimDir: string;
  /** Variables that route a child's `op` calls through this broker. */
  readonly env: Record<string, string>;
  close(): void;
}

function parseRequest(line: string, token: Buffer): BrokerRequest | string {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "malformed request";
  }
  const request = value as Partial<BrokerRequest> | null;
  const offered = Buffer.from(typeof request?.token === "string" ? request.token : "");
  if (offered.length !== token.length || !timingSafeEqual(offered, token)) return "invalid token";
  if (!Array.isArray(request?.args) || !request.args.every((arg) => typeof arg === "string")) {
    return "malformed request";
  }
  if (typeof request.cwd !== "string" || typeof request.env !== "object" || request.env === null) {
    return "malformed request";
  }
  if (!isBrokeredCommand(request.args)) return "command is not brokered";
  return request as BrokerRequest;
}

function fail(socket: Socket, message: string): void {
  socket.write(encodeFrame(FrameType.Stderr, Buffer.from(`pi-env op broker: ${message}\n`)));
  socket.end(encodeFrame(FrameType.Exit, Buffer.from(JSON.stringify({ code: 1 }))));
}

export function startBroker(options: BrokerOptions): Promise<Broker> {
  const shimDir = mkdtempSync(join(tmpdir(), "pi-env-op-"));
  chmodSync(shimDir, 0o700);
  const socketPath = join(shimDir, "broker.sock");
  const tokenText = randomBytes(32).toString("hex");
  const token = Buffer.from(tokenText);
  writeFileSync(join(shimDir, "op"), shimScript(options.realOp, options.node, options.client), {
    mode: 0o700,
  });

  // One op at a time, so parallel calls wait for the first approval instead of each prompting.
  let queue: Promise<void> = Promise.resolve();

  const run = (socket: Socket, request: BrokerRequest, stdin: Buffer[]): Promise<void> =>
    new Promise((resolve) => {
      if (socket.destroyed) return resolve();
      const env = { ...request.env };
      delete env[BrokerEnv.Socket];
      delete env[BrokerEnv.Token];
      // Not detached: op derives its authorization session from Pi's controlling terminal.
      const child = spawn(options.realOp, request.args, {
        cwd: request.cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
      const timer = setTimeout(() => child.kill("SIGTERM"), RUN_TIMEOUT_MS);
      const onClose = () => child.kill("SIGTERM");
      socket.once("close", onClose);
      child.stdout.on("data", (chunk: Buffer) =>
        socket.write(encodeFrame(FrameType.Stdout, chunk)),
      );
      child.stderr.on("data", (chunk: Buffer) =>
        socket.write(encodeFrame(FrameType.Stderr, chunk)),
      );
      child.stdin.on("error", () => {});
      for (const chunk of stdin) child.stdin.write(chunk);
      child.stdin.end();
      const settle = (code: number) => {
        clearTimeout(timer);
        socket.off("close", onClose);
        if (!socket.destroyed)
          socket.end(encodeFrame(FrameType.Exit, Buffer.from(JSON.stringify({ code }))));
        resolve();
      };
      child.once("error", (error) => {
        if (!socket.destroyed)
          socket.write(
            encodeFrame(FrameType.Stderr, Buffer.from(`pi-env op broker: ${error.message}\n`)),
          );
        settle(127);
      });
      child.once("close", (code, signal) =>
        settle(code ?? 128 + (signal ? (osConstants.signals[signal] ?? 0) : 1)),
      );
    });

  // Half-open: the client ends its side after stdin, then waits for the result.
  const server: Server = createServer({ allowHalfOpen: true }, (socket) => {
    let received = Buffer.alloc(0);
    let request: BrokerRequest | undefined;
    const stdin: Buffer[] = [];
    socket.on("error", () => {});
    socket.on("data", (chunk: Buffer) => {
      if (request) return void stdin.push(chunk);
      received = Buffer.concat([received, chunk]);
      const newline = received.indexOf(0x0a);
      if (newline < 0) {
        if (received.length > MAX_REQUEST_BYTES) fail(socket, "request too large");
        return;
      }
      const parsed = parseRequest(received.subarray(0, newline).toString("utf8"), token);
      if (typeof parsed === "string") return fail(socket, parsed);
      request = parsed;
      const rest = received.subarray(newline + 1);
      if (rest.length > 0) stdin.push(rest);
    });
    // The client half-closes after stdin ends; only then is the request complete.
    socket.on("end", () => {
      if (!request) return;
      const ready = request;
      queue = queue.then(() => run(socket, ready, stdin));
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
      server.off("error", reject);
      resolve({
        shimDir,
        env: { [BrokerEnv.Socket]: socketPath, [BrokerEnv.Token]: tokenText },
        close() {
          server.close();
          rmSync(shimDir, { recursive: true, force: true });
        },
      });
    });
  });
}
