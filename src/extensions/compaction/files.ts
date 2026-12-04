import { statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";

export interface FileDetails {
  readonly readFiles: string[];
  readonly modifiedFiles: string[];
}

// Read-only files collapse into their folder once a folder holds this many.
const FOLDER_ROLLUP_MIN = 3;
const PATH_TOKEN = /(?:\.{0,2}\/|~\/)?[\w.-]+(?:\/[\w.-]+)+/g;
const IGNORED = [/\/node_modules\//, /\/\.git\//, /^\/nix\/store\//, /\/SKILL\.md$/];

/**
 * Lists the files a compacted span interacted with: modified files individually, read-only files rolled up by
 * folder. pi carries file lists forward only from its own compactions, so earlier extension compactions are
 * merged here.
 */
export function fileOverview(
  event: SessionBeforeCompactEvent,
  cwd: string,
): { section: string; details: FileDetails } {
  const { modified, read } = touchedPaths(event, cwd);
  // Modified files are always shown; dependency, skill, and scratch reads are noise.
  const shown = (paths: Iterable<string>, filtered: boolean) =>
    [...new Set([...paths].flatMap((path) => displayPath(path, cwd, filtered) ?? []))].sort();
  const modifiedFiles = shown(modified, false);
  const readFiles = shown(read, true).filter((path) => !modifiedFiles.includes(path));

  const byFolder = new Map<string, string[]>();
  for (const path of readFiles)
    byFolder.set(dirname(path), [...(byFolder.get(dirname(path)) ?? []), path]);
  const readLines = [...byFolder].flatMap(([folder, paths]) =>
    paths.length >= FOLDER_ROLLUP_MIN ? [`${folder}/ (${paths.length} files)`] : paths,
  );
  const lines = [
    ...(modifiedFiles.length ? ["Modified:", ...modifiedFiles.map((path) => `- ${path}`)] : []),
    ...(readLines.length ? ["Read:", ...readLines.map((line) => `- ${line}`)] : []),
  ];
  return {
    section: lines.length ? `\n\n## Files\n${lines.join("\n")}` : "",
    details: { readFiles, modifiedFiles },
  };
}

function touchedPaths(event: SessionBeforeCompactEvent, cwd: string) {
  const { fileOps, messagesToSummarize, turnPrefixMessages } = event.preparation;
  const modified = new Set([...fileOps.edited, ...fileOps.written]);
  const read = new Set(fileOps.read);
  // Each extension compaction already carries its predecessors' lists, so the latest one suffices.
  const earlier = [...event.branchEntries]
    .reverse()
    .find((entry) => entry.type === "compaction" && entry.fromHook && isFileDetails(entry.details));
  const details = earlier?.type === "compaction" ? earlier.details : undefined;
  if (isFileDetails(details)) {
    for (const path of details.modifiedFiles) modified.add(path);
    for (const path of details.readFiles) read.add(path);
  }
  for (const path of bashPaths([...messagesToSummarize, ...turnPrefixMessages], cwd))
    read.add(path);
  return { modified, read };
}

// pi tracks only read/edit/write tool paths; bash commands that name existing files also count.
function bashPaths(messages: AgentMessage[], cwd: string): string[] {
  const commands = messages.flatMap((message) =>
    message.role === "assistant"
      ? message.content.flatMap((block) =>
          block.type === "toolCall" && block.name === "bash"
            ? [String(block.arguments.command ?? "")]
            : [],
        )
      : [],
  );
  return commands.flatMap((command) =>
    (command.match(PATH_TOKEN) ?? []).flatMap((token) => {
      const path = resolve(cwd, token.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
      return statSync(path, { throwIfNoEntry: false })?.isFile() ? [path] : [];
    }),
  );
}

function displayPath(path: string, cwd: string, filtered: boolean): string | undefined {
  const absolute = resolve(cwd, path);
  const local = relative(cwd, absolute);
  const outside = local.startsWith("..") || isAbsolute(local);
  const noise =
    IGNORED.some((pattern) => pattern.test(absolute)) || (outside && absolute.startsWith(tmpdir()));
  if (filtered && noise) return undefined;
  return outside ? absolute : local;
}

function isFileDetails(value: unknown): value is FileDetails {
  if (typeof value !== "object" || value === null) return false;
  const { readFiles, modifiedFiles } = value as Partial<Record<keyof FileDetails, unknown>>;
  return [readFiles, modifiedFiles].every(
    (list) => Array.isArray(list) && list.every((path) => typeof path === "string"),
  );
}
