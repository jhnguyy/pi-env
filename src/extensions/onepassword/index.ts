import { accessSync, closeSync, constants, openSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { resolveNodeCommand } from "../../packages/process/platform";
import { startBroker, type Broker } from "./broker";

// Child sessions load this extension in the same process; one broker serves them all.
const key = Symbol.for("pi-env.onepassword-broker");
const shared = globalThis as typeof globalThis & { [key]?: Promise<Broker | undefined> };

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
    const candidate = join(dir, name);
    try {
      accessSync(candidate, constants.X_OK);
      return candidate;
    } catch {
      /* keep looking */
    }
  }
  return undefined;
}

async function install(): Promise<Broker | undefined> {
  if (process.platform === "win32" || !hasControllingTerminal()) return undefined;
  const realOp = findOnPath("op", process.env.PATH ?? "");
  if (!realOp) return undefined;
  const broker = await startBroker({
    realOp,
    node: resolveNodeCommand(),
    client: resolve(__dirname, "client.js"),
  });
  Object.assign(process.env, broker.env, {
    PATH: `${broker.shimDir}${delimiter}${process.env.PATH ?? ""}`,
  });
  process.once("exit", () => broker.close());
  return broker;
}

export default function (): void {
  shared[key] ??= install().catch(() => undefined);
}
