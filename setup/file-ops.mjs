import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Effect } from "effect";
import { reconcileNamedBlocks } from "./managed-block.mjs";
import { changed, ok } from "./report.mjs";
import { isSetupError, SetupFileError } from "./setup-errors.mjs";

export function pathExistsOrIsSymlink(path) {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

export function fileEffect(operation, path, thunk) {
  return Effect.try({
    try: thunk,
    catch: (cause) => (isSetupError(cause) ? cause : new SetupFileError(operation, path, cause)),
  });
}

export function managedFileEffect(path, blocks, label) {
  return fileEffect("update managed blocks", path, () => {
    const exists = existsSync(path);
    const current = exists ? readFileSync(path, "utf8") : "";
    const { next, changed: names } = reconcileNamedBlocks(
      current,
      blocks.map(({ name, source, enabled = true }) => ({
        name,
        body: enabled ? readFileSync(source, "utf8") : null,
      })),
    );
    if (names.length === 0) {
      ok(`${label} (managed blocks current)`);
      return;
    }
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, next);
    changed(`${label} (${exists ? "updated" : "created with"}: ${names.join(", ")})`);
  });
}
