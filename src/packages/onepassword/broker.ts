import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  accessSync,
  closeSync,
  constants,
  mkdtempSync,
  openSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { constants as osConstants, tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export const BrokerEnv = { Socket: "PI_ENV_OP_BROKER", Token: "PI_ENV_OP_BROKER_TOKEN" } as const;

/** Sent as the whole connection; stdin is base64 and only present for `op inject`. */
export interface BrokerRequest {
  readonly token: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
  readonly stdin?: string;
}

/** Sent as the whole reply; stdout and stderr are base64. */
export interface BrokerReply {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

const MAX_BYTES = 16 * 1024 * 1024;
const RUN_TIMEOUT_MS = 5 * 60_000;

/** Read-only `op` commands the broker runs; anything else keeps op's own per-process authorization. */
const BROKERED = [
  "read",
  "inject",
  "whoami",
  "item get",
  "item list",
  "vault get",
  "vault list",
  "document get",
];

function isBrokered(args: readonly string[]): boolean {
  return BROKERED.includes(args[0] ?? "") || BROKERED.includes(`${args[0]} ${args[1]}`);
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Commands without a controlling terminal (Pi's detached bash children) go to the broker;
 * anything that can open /dev/tty already shares the terminal authorization and runs op directly.
 */
function shimScript(realOp: string, node: string, client: string): string {
  const cases = BROKERED.map((command) =>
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

function reply(code: number, stdout: Buffer, stderr: Buffer | string): string {
  const err = typeof stderr === "string" ? Buffer.from(`pi-env op broker: ${stderr}\n`) : stderr;
  return JSON.stringify({
    code,
    stdout: stdout.toString("base64"),
    stderr: err.toString("base64"),
  } satisfies BrokerReply);
}

function parse(text: string, token: Buffer): BrokerRequest | string {
  let request: Partial<BrokerRequest>;
  try {
    request = (JSON.parse(text) as Partial<BrokerRequest> | null) ?? {};
  } catch {
    return "malformed request";
  }
  const offered = Buffer.from(typeof request?.token === "string" ? request.token : "");
  if (offered.length !== token.length || !timingSafeEqual(offered, token)) return "invalid token";
  const valid =
    Array.isArray(request?.args) &&
    request.args.every((arg) => typeof arg === "string") &&
    typeof request.cwd === "string" &&
    typeof request.env === "object" &&
    request.env !== null;
  if (!valid) return "malformed request";
  return isBrokered(request.args!) ? (request as BrokerRequest) : "command is not brokered";
}

function runOp(realOp: string, request: BrokerRequest, signal: AbortSignal): Promise<string> {
  return new Promise((resolve) => {
    const env = { ...request.env };
    delete env[BrokerEnv.Socket];
    delete env[BrokerEnv.Token];
    // Not detached: op derives its authorization session from Pi's controlling terminal.
    const child = spawn(realOp, request.args, {
      cwd: request.cwd,
      env,
      signal,
      timeout: RUN_TIMEOUT_MS,
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let size = 0;
    const collect = (into: Buffer[]) => (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) child.kill();
      else into.push(chunk);
    };
    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.stdin.on("error", () => {});
    child.stdin.end(request.stdin ? Buffer.from(request.stdin, "base64") : undefined);
    child.on("error", (error) => resolve(reply(127, Buffer.alloc(0), error.message)));
    child.on("close", (code, killed) =>
      resolve(
        reply(
          code ?? 128 + (killed ? (osConstants.signals[killed] ?? 0) : 1),
          Buffer.concat(stdout),
          Buffer.concat(stderr),
        ),
      ),
    );
  });
}

export interface Broker {
  readonly shimDir: string;
  /** Variables that route a child's `op` calls through this broker. */
  readonly env: Record<string, string>;
  close(): void;
}

export function startBroker(options: {
  realOp: string;
  node: string;
  client: string;
}): Promise<Broker> {
  const shimDir = mkdtempSync(join(tmpdir(), "pi-env-op-"));
  const socketPath = join(shimDir, "broker.sock");
  const tokenText = randomBytes(32).toString("hex");
  const token = Buffer.from(tokenText);
  writeFileSync(join(shimDir, "op"), shimScript(options.realOp, options.node, options.client), {
    mode: 0o700,
  });

  // One op at a time, so parallel calls wait for the first approval instead of each prompting.
  let queue = Promise.resolve();

  // Half-open: the client ends its side after the request, then waits for the reply.
  const server = createServer({ allowHalfOpen: true }, (socket) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const closed = new AbortController();
    socket.on("error", () => {});
    socket.on("close", () => closed.abort());
    socket.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > MAX_BYTES) socket.destroy();
      else chunks.push(chunk);
    });
    socket.on("end", () => {
      const request = parse(Buffer.concat(chunks).toString("utf8"), token);
      if (typeof request === "string") return void socket.end(reply(1, Buffer.alloc(0), request));
      queue = queue.then(async () => {
        if (!closed.signal.aborted) socket.end(await runOp(options.realOp, request, closed.signal));
      });
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, () => {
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

function hasControllingTerminal(): boolean {
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
}

function findOnPath(name: string, path: string): string | undefined {
  for (const dir of path.split(delimiter).filter(Boolean)) {
    try {
      accessSync(join(dir, name), constants.X_OK);
      return join(dir, name);
    } catch {
      /* keep looking */
    }
  }
  return undefined;
}

// Child sessions load extensions in the same process; one broker serves them all.
const key = Symbol.for("pi-env.onepassword-broker");
const shared = globalThis as typeof globalThis & { [key]?: Promise<unknown> };

/** Route this process's children's `op` calls through its terminal, when it has one and `op` exists. */
export function installBroker(options: { node: string; client: string }): void {
  shared[key] ??= (async () => {
    const realOp = findOnPath("op", process.env.PATH ?? "");
    if (process.platform === "win32" || !realOp || !hasControllingTerminal()) return;
    const broker = await startBroker({ realOp, ...options });
    Object.assign(process.env, broker.env, {
      PATH: `${broker.shimDir}${delimiter}${process.env.PATH ?? ""}`,
    });
    process.once("exit", () => broker.close());
  })().catch(() => undefined);
}
