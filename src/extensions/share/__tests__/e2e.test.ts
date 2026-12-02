import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import { expect, it } from "vitest";
import { isolatedTmux } from "../../../packages/pi/test-support/tmux";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

it("/share-private in real Pi opens the repository prompt", async () => {
  const { root, command: tmux, waitFor } = isolatedTmux("pi-private-share-e2e-");

  const agent = join(root, "agent");
  mkdirSync(agent);
  writeFileSync(
    join(agent, "settings.json"),
    JSON.stringify({ quietStartup: true, tuiMode: "regular" }),
  );
  const session = SessionManager.create(root, join(root, "sessions"));
  session.appendMessage({
    role: "user",
    content: "synthetic share routing check",
    timestamp: Date.now(),
  });
  const cli = join(
    process.cwd(),
    "node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js",
  );
  const extension = join(process.cwd(), "src/extensions/share/dist/index.js");
  tmux(
    "new-session",
    "-d",
    "-s",
    "share",
    "-x",
    "120",
    "-y",
    "40",
    `env PI_CODING_AGENT_DIR=${quote(agent)} PI_OFFLINE=1 ${quote(process.execPath)} ${quote(cli)} --no-extensions --no-skills --no-prompt-templates --no-themes --no-context-files -e ${quote(extension)} --session ${quote(session.getSessionFile()!)} --offline`,
  );
  await waitFor("share", (text) => text.includes("No models available"));
  tmux("send-keys", "-t", "share", "-l", "/share-private");
  tmux("send-keys", "-t", "share", "Enter");
  const screen = await waitFor("share", (text) => text.includes("Private GitHub repository"));
  expect(screen).toContain("saved as your default");
  tmux("send-keys", "-t", "share", "Escape");
  await waitFor("share", (text) => !text.includes("Private GitHub repository"));
  expect(JSON.parse(readFileSync(join(agent, "settings.json"), "utf8"))).not.toHaveProperty(
    "share",
  );
});
