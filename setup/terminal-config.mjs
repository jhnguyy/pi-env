import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import { fileEffect } from "./file-ops.mjs";
import { changed, note, ok, section } from "./report.mjs";

export function configureTerminalToolsEffect(ctx, policy) {
  return Effect.gen(function* () {
    section("Terminal tools");
    if (!policy.terminal.enabled) {
      note("terminal tools (disabled by setup option)");
      return;
    }
    yield* configureTmuxEffect(ctx, policy);
  });
}

function configureTmuxEffect(ctx, policy) {
  const tmuxConf = join(ctx.home, ".tmux.conf");
  const sourceLine = `source-file ${join(ctx.sourceRoot, "setup/templates/tmux.conf")}`;
  return fileEffect("configure tmux", tmuxConf, () => {
    if (!policy.terminal.tmux.configure) {
      note("tmux config (managed externally)");
      return;
    }
    if (existsSync(tmuxConf) && readFileSync(tmuxConf, "utf8").includes(sourceLine)) {
      ok("tmux-gruvbox.conf sourced from ~/.tmux.conf");
    } else if (existsSync(tmuxConf)) {
      appendFileSync(tmuxConf, `\n${sourceLine}\n`);
      changed("tmux-gruvbox.conf appended to ~/.tmux.conf");
    } else {
      writeFileSync(tmuxConf, `${sourceLine}\n`);
      changed("tmux-gruvbox.conf → new ~/.tmux.conf");
    }
  });
}
