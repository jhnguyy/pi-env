import { lstatSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSkillsFromDir, parseFrontmatter } from "@earendil-works/pi-coding-agent";

// Inspect the source before Pi follows links. A target in the checkout need not
// exist on a machine that receives only the skill directories.
function linkErrors(path) {
  const entry = lstatSync(path);
  if (entry.isSymbolicLink()) return [`${path}: use a regular file or directory, not a symlink`];
  if (!entry.isDirectory()) return [];
  return readdirSync(path).flatMap((name) => linkErrors(join(path, name)));
}

// Home Manager ships skills/<name>/SKILL.md. Pi also accepts other layouts
// and inferred names, which would silently give the clients different menus.
export function skillErrors(dir) {
  const links = linkErrors(dir);
  if (links.length) return links;
  const { skills, diagnostics } = loadSkillsFromDir({ dir, source: "project" });
  const errors = diagnostics.map(({ path, message }) => `${path}: ${message}`);
  const expected = new Set(
    readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(dir, entry.name, "SKILL.md")),
  );
  if (!expected.size) errors.push(`${dir}: no skill directories`);
  for (const { filePath, name } of skills) {
    if (!expected.delete(filePath)) {
      errors.push(`${filePath}: not a top-level skill entry point`);
      continue;
    }
    const { frontmatter, body } = parseFrontmatter(readFileSync(filePath, "utf8"));
    if (frontmatter.name !== name || filePath !== join(dir, name, "SKILL.md")) {
      errors.push(`${filePath}: declare the directory name as the skill name`);
    }
    if (
      "disable-model-invocation" in frontmatter &&
      typeof frontmatter["disable-model-invocation"] !== "boolean"
    ) {
      errors.push(`${filePath}: disable-model-invocation must be boolean`);
    }
    if (!body.trim()) errors.push(`${filePath}: missing instructions`);
  }
  for (const path of expected) errors.push(`${path}: not discovered by Pi`);
  return errors;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const errors = skillErrors("skills");
  for (const error of errors) console.error(error);
  if (errors.length) process.exitCode = 1;
}
