import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { expect, it, onTestFinished } from "vitest";
import { fileOverview } from "../files";

it("lists files the session interacted with: modified individually, reads rolled up by folder", () => {
  const root = mkdtempSync(join(tmpdir(), "compaction-files-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const files = ["docs/a.md", "docs/b.md", "docs/c.md", "src/x.ts", "src/y.ts", "src/z.ts"];
  for (const file of [...files, "skills/review/SKILL.md", "node_modules/p/index.js"]) {
    mkdirSync(join(root, file, ".."), { recursive: true });
    writeFileSync(join(root, file), "");
  }
  const at = (paths: string[]) => new Set(paths.map((path) => join(root, path)));
  const event: SessionBeforeCompactEvent = {
    type: "session_before_compact",
    reason: "manual",
    willRetry: false,
    signal: new AbortController().signal,
    // An earlier extension compaction's lists carry forward; pi only carries its own.
    branchEntries: [
      {
        type: "compaction",
        id: "c1",
        parentId: null,
        timestamp: "2026-12-01T00:00:00.000Z",
        summary: "",
        firstKeptEntryId: "e1",
        tokensBefore: 1,
        fromHook: true,
        details: { readFiles: ["notes/plan.md"], modifiedFiles: ["src/old.ts"] },
      },
    ],
    preparation: {
      firstKeptEntryId: "kept",
      tokensBefore: 1,
      isSplitTurn: false,
      turnPrefixMessages: [],
      // Bash commands count when they name an existing file outside dependencies.
      messagesToSummarize: [
        {
          role: "assistant",
          content: [
            {
              type: "toolCall",
              id: "call-1",
              name: "bash",
              arguments: {
                command: "rg launcher src/z.ts missing/file.ts && cat node_modules/p/index.js",
              },
            },
          ],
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
        },
      ],
      fileOps: {
        read: at([
          "docs/a.md",
          "docs/b.md",
          "docs/c.md",
          "src/x.ts",
          "src/y.ts",
          "skills/review/SKILL.md",
        ]),
        written: new Set<string>(),
        // A modified skill file stays listed even though skill reads are filtered as noise.
        edited: at(["src/y.ts", "skills/review/SKILL.md"]),
      },
      settings: { enabled: true, reserveTokens: 1, keepRecentTokens: 1 },
    },
  };

  expect(fileOverview(event, root).section).toBe(
    [
      "\n\n## Files",
      "Modified:",
      "- skills/review/SKILL.md",
      "- src/old.ts",
      "- src/y.ts",
      "Read:",
      "- docs/ (3 files)",
      "- notes/plan.md",
      "- src/x.ts",
      "- src/z.ts",
    ].join("\n"),
  );
});
