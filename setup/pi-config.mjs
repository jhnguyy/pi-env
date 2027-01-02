import { join } from "node:path";
import { Effect } from "effect";
import { managedFileEffect } from "./file-ops.mjs";
import { changed, displayPath, ok, section } from "./report.mjs";

const ManagedFiles = Object.freeze([
  {
    path: "SYSTEM.md",
    blocks: [{ name: "system", source: "setup/templates/SYSTEM.md" }],
  },
  {
    path: "APPEND_SYSTEM.md",
    blocks: [
      { name: "append-system", source: "setup/templates/APPEND_SYSTEM.md" },
      { name: "correspondence", enabled: false },
    ],
  },
  {
    path: "APPEND_SYSTEM_ROOT.md",
    blocks: [{ name: "root-guidance", source: "setup/templates/APPEND_SYSTEM_ROOT.md" }],
  },
  {
    path: "AGENTS.md",
    blocks: [{ name: "agent-guidelines", enabled: false }],
  },
]);

export function configurePiEffect(ctx) {
  return Effect.gen(function* () {
    section("Pi");
    yield* registerSettingsEffect(ctx);
    if (ctx.env.PI_ENV_GUIDANCE !== "1") return;
    for (const { path, blocks } of ManagedFiles) {
      const resolved = blocks.map((block) =>
        block.enabled === false ? block : { ...block, source: join(ctx.sourceRoot, block.source) },
      );
      const target = join(ctx.agentDir, path);
      yield* managedFileEffect(target, resolved, displayPath(target, ctx.home));
    }
  });
}

function registerSettingsEffect(ctx) {
  return Effect.gen(function* () {
    const settingsFile = join(ctx.agentDir, "settings.json");
    const commandResult = yield* ctx.command(
      ctx.setupNodeBin,
      [
        "setup/apply-managed-settings.mjs",
        settingsFile,
        ctx.repo,
        ...(ctx.env.PI_ENV_RESET_SETTINGS === "1" ? ["--reset"] : []),
      ],
      { cwd: ctx.sourceRoot },
    );
    if (commandResult.stderr.trim()) console.error(commandResult.stderr.trim());
    const result = commandResult.stdout.trim();
    switch (result) {
      case "unchanged":
        ok("settings and package registration");
        break;
      case "created":
        changed("settings.json created with baseline and package registration");
        break;
      case "updated":
        changed("settings package registration updated");
        break;
      default:
        if (result) console.log(result);
    }
  });
}
