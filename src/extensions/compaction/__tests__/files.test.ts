import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished } from "vitest";
import { fileOverview } from "../files";

function repo(files: string[]): string {
  const root = mkdtempSync(join(tmpdir(), "idle-compaction-files-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  for (const file of files) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  return root;
}

function compaction(
  root: string,
  fileOps: { read?: string[]; edited?: string[] },
  bashCommands: string[] = [],
  branchEntries: SessionBeforeCompactEvent["branchEntries"] = [],
): SessionBeforeCompactEvent {
  return {
    type: "session_before_compact",
    reason: "manual",
    willRetry: false,
    signal: new AbortController().signal,
    branchEntries,
    preparation: {
      firstKeptEntryId: "kept",
      tokensBefore: 1,
      isSplitTurn: false,
      turnPrefixMessages: [],
      messagesToSummarize: bashCommands.map((command, index) => ({
        role: "assistant",
        content: [{ type: "toolCall", id: `call-${index}`, name: "bash", arguments: { command } }],
        api: "anthropic-messages",
        provider: "anthropic",
        model: "test",
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: "toolUse",
        timestamp: 0,
      })),
      fileOps: {
        read: new Set((fileOps.read ?? []).map((file) => join(root, file))),
        written: new Set<string>(),
        edited: new Set((fileOps.edited ?? []).map((file) => join(root, file))),
      },
      settings: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 },
    },
  };
}

it("lists modified files and rolls read-only files up by folder", () => {
  const root = repo(["docs/a.md", "docs/b.md", "docs/c.md", "src/x.ts", "src/y.ts"]);
  const overview = fileOverview(
    compaction(root, {
      read: ["docs/a.md", "docs/b.md", "docs/c.md", "src/x.ts", "src/y.ts"],
      edited: ["src/y.ts"],
    }),
    root,
  );

  expect(overview.section).toBe(
    "\n\n## Files\nModified:\n- src/y.ts\nRead:\n- docs/ (3 files)\n- src/x.ts",
  );
  expect(overview.details).toEqual({
    readFiles: ["docs/a.md", "docs/b.md", "docs/c.md", "src/x.ts"],
    modifiedFiles: ["src/y.ts"],
  });
});

it("counts existing files that bash commands named and drops dependencies and skills", () => {
  const root = repo(["src/z.ts", "node_modules/p/index.js", "skills/a/SKILL.md"]);
  const overview = fileOverview(
    compaction(root, {}, [
      "rg launcher src/z.ts missing/file.ts && cat node_modules/p/index.js skills/a/SKILL.md",
    ]),
    root,
  );

  expect(overview.details).toEqual({ readFiles: ["src/z.ts"], modifiedFiles: [] });
});

it("keeps modified skill files that read filtering would hide", () => {
  const root = repo(["skills/review/SKILL.md"]);
  const overview = fileOverview(
    compaction(root, { read: ["skills/review/SKILL.md"], edited: ["skills/review/SKILL.md"] }),
    root,
  );

  expect(overview.details).toEqual({ readFiles: [], modifiedFiles: ["skills/review/SKILL.md"] });
});

it("carries forward files from an earlier extension compaction", () => {
  const root = repo([]);
  const earlier = {
    type: "compaction" as const,
    id: "c1",
    parentId: null,
    timestamp: "2026-12-01T00:00:00.000Z",
    summary: "",
    firstKeptEntryId: "e1",
    tokensBefore: 1,
    fromHook: true,
    details: { readFiles: ["notes/plan.md"], modifiedFiles: ["src/old.ts"] },
  };
  const overview = fileOverview(compaction(root, {}, [], [earlier]), root);

  expect(overview.details).toEqual({ readFiles: ["notes/plan.md"], modifiedFiles: ["src/old.ts"] });
});
