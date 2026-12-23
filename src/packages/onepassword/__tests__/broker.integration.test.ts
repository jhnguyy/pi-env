import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import * as Platform from "../../process/platform";
import * as TempDir from "../../test-support/temp-dir";
import * as Broker from "../broker";

const node = Platform.resolveNodeCommand();
// The built sidecar, as Pi loads it; run `nub run build` first.
const client = resolve(__dirname, "../../../extensions/general/dist/op-client.js");

// Reports who started it, so a test can tell a brokered run from a direct one.
// A shell wrapper, because Node would parse flags such as --env-file in the script's arguments.
function writeFakeOp(dir: string): string {
  const path = join(dir, "fake-op");
  writeFileSync(path, `#!/bin/sh\nexec '${node}' '${path}.js' -- "$@"\n`, { mode: 0o700 });
  writeFileSync(
    `${path}.js`,
    `
const { writeFileSync } = require("node:fs");
const args = process.argv.slice(3);
if (args[0] === "big") {
  process.stdout.write("x".repeat(Number(args[1])));
  return;
}
if (args[0] === "signal") {
  process.kill(process.pid, "SIGTERM");
  return;
}
if (args[0] === "hang") {
  writeFileSync(args[1], String(process.pid));
  setInterval(() => {}, 1000);
  return;
}
let stdin = "";
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ ppid: process.ppid, args, cwd: process.cwd(), stdin, leak: process.env.PI_ENV_OP_BROKER_TOKEN ?? null }));
  console.error("to stderr");
  process.exit(Number(process.env.FAKE_EXIT ?? 0));
});
`,
  );
  return path;
}

// Detached with stdin ignored unless a test supplies input, like Pi's bash tool, so the shim has
// no controlling terminal. The trailing exit keeps sh from exec-ing the shim, so a direct run has
// sh as its parent.
function startShim(
  broker: Broker.Broker,
  command: string,
  cwd: string,
  options: { env?: Record<string, string>; stdin?: string } = {},
) {
  const child = spawn("/bin/sh", ["-c", `${command}; exit $?`], {
    cwd,
    detached: true,
    stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      ...broker.env,
      ...options.env,
      PATH: `${broker.shimDir}:${process.env.PATH}`,
    },
  });
  child.stdin?.end(options.stdin);
  return child;
}

function finish(child: ReturnType<typeof startShim>) {
  let stdout = "";
  let stderr = "";
  child.stdout!.on("data", (c) => (stdout += c));
  child.stderr!.on("data", (c) => (stderr += c));
  return new Promise<{ code: number | null; stdout: string; stderr: string }>((done) =>
    child.on("close", (code) => done({ code, stdout, stderr })),
  );
}

async function fixture() {
  const dir = await TempDir.forTest("pi-env-op-broker-");
  const broker = await Broker.startBroker({ realOp: writeFakeOp(dir), node, client });
  onTestFinished(() => broker.close());
  return { dir, broker };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe.runIf(process.platform !== "win32")("1Password terminal broker", () => {
  it("runs op from the broker's process with the caller's args, cwd and exit code", async () => {
    const { dir, broker } = await fixture();
    const result = await finish(
      startShim(broker, "op run --env-file=.env -- cmd", dir, { env: { FAKE_EXIT: "3" } }),
    );
    expect(result.code).toBe(3);
    expect(result.stderr).toBe("to stderr\n");
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      ppid: process.pid,
      args: ["run", "--env-file=.env", "--", "cmd"],
      stdin: "",
      leak: null,
    });
    expect(report.cwd).toMatch(/pi-env-op-broker-/);
  });

  it("passes stdin to op inject", async () => {
    const { dir, broker } = await fixture();
    const result = await finish(startShim(broker, "op inject", dir, { stdin: "template" }));
    expect(JSON.parse(result.stdout)).toMatchObject({ ppid: process.pid, stdin: "template" });
  });

  it("runs op directly when an argument is a process-substitution path", async () => {
    const { dir, broker } = await fixture();
    const result = await finish(startShim(broker, "op inject -i /dev/fd/0", dir));
    expect(JSON.parse(result.stdout).ppid).not.toBe(process.pid);
  });

  it("runs op directly when a call other than op inject has input", async () => {
    const { dir, broker } = await fixture();
    const result = await finish(startShim(broker, "op run -- cat", dir, { stdin: "input" }));
    expect(JSON.parse(result.stdout)).toMatchObject({ stdin: "input" });
    expect(JSON.parse(result.stdout).ppid).not.toBe(process.pid);
  });

  it("runs op directly when the caller has a session token", async () => {
    const { dir, broker } = await fixture();
    const result = await finish(
      startShim(broker, "op whoami", dir, { env: { OP_SESSION_test: "token" } }),
    );
    expect(JSON.parse(result.stdout).ppid).not.toBe(process.pid);
  });

  it("delivers all output to a slow reader", async () => {
    const { dir, broker } = await fixture();
    const bytes = 8 * 1024 * 1024;
    const result = await finish(startShim(broker, `op big ${bytes} | (sleep 1; wc -c)`, dir));
    expect(result.stdout.trim()).toBe(String(bytes));
  });

  it("reports op's death by signal as the shell does", async () => {
    const { dir, broker } = await fixture();
    const result = await finish(startShim(broker, "op signal", dir));
    expect(result.code).toBe(143);
  });

  it("refuses a caller without the session token", async () => {
    const { dir, broker } = await fixture();
    const result = await finish(
      startShim(broker, "op read op://v/i/f", dir, { env: { PI_ENV_OP_BROKER_TOKEN: "wrong" } }),
    );
    expect(result).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "pi-env op broker: invalid token\n",
    });
  });

  it("stops op when the calling command is killed", async () => {
    const { dir, broker } = await fixture();
    const pidFile = join(dir, "op.pid");
    const shim = startShim(broker, `op hang ${pidFile}`, dir);
    const closed = finish(shim);
    await expect.poll(() => existsSync(pidFile), { timeout: 5_000 }).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    process.kill(-shim.pid!, "SIGTERM");
    await closed;
    await expect.poll(() => isAlive(pid), { timeout: 5_000 }).toBe(false);
  });

  it("stops running op calls when the process exits", async () => {
    const { dir, broker } = await fixture();
    const pidFile = join(dir, "op.pid");
    const closed = finish(startShim(broker, `op hang ${pidFile}`, dir));
    await expect.poll(() => existsSync(pidFile), { timeout: 5_000 }).toBe(true);
    const pid = Number(readFileSync(pidFile, "utf8"));
    broker.closeSync();
    await closed;
    await expect.poll(() => isAlive(pid), { timeout: 5_000 }).toBe(false);
    expect(existsSync(broker.shimDir)).toBe(false);
  });
});
