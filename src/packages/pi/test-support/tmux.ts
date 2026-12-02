import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { onTestFinished } from "vitest";

export function isolatedTmux(prefix: string) {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const socket = join(root, "tmux.sock");
  const command = (...args: string[]) =>
    execFileSync("tmux", ["-S", socket, "-f", "/dev/null", ...args], { encoding: "utf8" });
  onTestFinished(() => {
    const errors: unknown[] = [];
    for (const cleanup of [
      () => {
        if (existsSync(socket)) command("kill-server");
      },
      () => rmSync(root, { recursive: true, force: true }),
    ]) {
      try {
        cleanup();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0) throw new AggregateError(errors, "Isolated tmux cleanup failed");
  });
  return {
    root,
    command,
    async waitFor(target: string, matches: (screen: string) => boolean): Promise<string> {
      const deadline = Date.now() + 15_000;
      let screen = "";
      while (Date.now() < deadline) {
        screen = command("capture-pane", "-p", "-t", target);
        if (matches(screen)) return screen;
        await setTimeout(100);
      }
      throw new Error(`Expected screen state was not reached: ${screen}`);
    },
  };
}
