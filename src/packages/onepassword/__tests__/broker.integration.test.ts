import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { resolveNodeCommand } from "../../process/platform";
import * as TempDir from "../../test-support/temp-dir";
import { startBroker } from "../broker";

const node = resolveNodeCommand();
// The built sidecar, as Pi loads it; run `nub run build` first.
const client = resolve(__dirname, "../../../extensions/general/dist/op-client.js");

// Reports who started it, so a test can tell a brokered run from a direct one.
function writeFakeOp(dir: string): string {
  const path = join(dir, "fake-op");
  writeFileSync(
    path,
    `#!${node}
let stdin = "";
process.stdin.on("data", (c) => (stdin += c));
process.stdin.on("end", () => {
  console.log(JSON.stringify({ ppid: process.ppid, args: process.argv.slice(2), cwd: process.cwd(), stdin, leak: process.env.PI_ENV_OP_BROKER_TOKEN ?? null }));
  console.error("to stderr");
  process.exit(Number(process.env.FAKE_EXIT ?? 0));
});
`,
    { mode: 0o700 },
  );
  return path;
}

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}

// Detached, like Pi's bash tool, so the shim has no controlling terminal.
function runShim(
  shimDir: string,
  env: Record<string, string>,
  command: string,
  cwd: string,
): Promise<Run> {
  return new Promise((done) => {
    // The trailing exit keeps sh from exec-ing the shim, so a direct run has sh as its parent.
    const child = spawn("/bin/sh", ["-c", `${command}; exit $?`], {
      cwd,
      detached: true,
      env: { ...process.env, ...env, PATH: `${shimDir}:${process.env.PATH}` },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (c) => (stdout += c));
    child.stderr.on("data", (c) => (stderr += c));
    child.stdin.end("template body");
    child.on("close", (code) => done({ code, stdout, stderr }));
  });
}

async function fixture() {
  const dir = await TempDir.forTest("pi-env-op-broker-");
  const broker = await startBroker({ realOp: writeFakeOp(dir), node, client });
  onTestFinished(() => broker.close());
  return { dir, broker };
}

describe.runIf(process.platform !== "win32")("1Password terminal broker", () => {
  it("runs read-only commands from the broker's process with the caller's args, cwd, stdin and exit code", async () => {
    const { dir, broker } = await fixture();
    const result = await runShim(
      broker.shimDir,
      { ...broker.env, FAKE_EXIT: "3" },
      "op inject --account x",
      dir,
    );
    expect(result.code).toBe(3);
    expect(result.stderr).toBe("to stderr\n");
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({
      ppid: process.pid,
      args: ["inject", "--account", "x"],
      stdin: "template body",
      leak: null,
    });
    expect(report.cwd).toMatch(/pi-env-op-broker-/);
  });

  it("does not forward stdin to commands that do not read it", async () => {
    const { dir, broker } = await fixture();
    const result = await runShim(broker.shimDir, broker.env, "op read op://vault/item/field", dir);
    expect(JSON.parse(result.stdout)).toMatchObject({ ppid: process.pid, stdin: "" });
  });

  it("runs other commands directly", async () => {
    const { dir, broker } = await fixture();
    const result = await runShim(broker.shimDir, broker.env, "op item delete abc", dir);
    expect(JSON.parse(result.stdout).ppid).not.toBe(process.pid);
  });

  it("refuses a caller without the session token", async () => {
    const { dir, broker } = await fixture();
    const result = await runShim(
      broker.shimDir,
      { ...broker.env, PI_ENV_OP_BROKER_TOKEN: "wrong" },
      "op read op://v/i/f",
      dir,
    );
    expect(result).toMatchObject({
      code: 1,
      stdout: "",
      stderr: "pi-env op broker: invalid token\n",
    });
  });
});
