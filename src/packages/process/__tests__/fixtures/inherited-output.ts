import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";

const [releasePath, mode] = process.argv.slice(2);
if (!releasePath) throw new Error("Missing release path");

if (mode === "writer") {
  const deadline = Date.now() + 5_000;
  while (!existsSync(releasePath)) {
    if (Date.now() >= deadline) process.exit(1);
    await delay(10);
  }
  process.stdout.write("after exit\n");
} else {
  spawn(process.execPath, [import.meta.filename, releasePath, "writer"], {
    stdio: ["ignore", "inherit", "ignore"],
  }).unref();
}
