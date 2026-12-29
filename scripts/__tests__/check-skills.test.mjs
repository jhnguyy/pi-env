import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { skillErrors } from "../check-skills.mjs";
import { changedVerificationPlan, fullVerificationPlan } from "../verification-plan.mjs";

it("checks skill deletions before commit as well as the full tree", () => {
  const change = { files: ["skills/demo/SKILL.md"], edited: [] };
  for (const plan of [
    changedVerificationPlan(change, { checksOnly: true }),
    fullVerificationPlan([]),
  ]) {
    expect(plan.map((step) => step.label)).toContain("check:skills");
  }
});

it("rejects links in skill sources even when discovery succeeds in the checkout", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "skill-links-"));
  onTestFinished(() => rmSync(root, { force: true, recursive: true }));
  const dir = join(root, "skills");
  const skill = join(dir, "demo");
  mkdirSync(join(skill, "references"), { recursive: true });
  writeFileSync(
    join(skill, "SKILL.md"),
    "---\nname: demo\ndescription: Try a demo\n---\nRead [more](references/guide.md).\n",
  );
  const link = join(skill, "references/guide.md");
  writeFileSync(join(root, "guide.md"), "Only in the checkout");
  symlinkSync("../../../guide.md", link);
  expect(skillErrors(dir)).toEqual([expect.stringContaining(link)]);
  rmSync(link);
  writeFileSync(link, "Travels with the skill");
  expect(skillErrors(dir)).toEqual([]);
});

it("requires a portable, discoverable skill with explicit invocation semantics", ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "skills-"));
  onTestFinished(() => rmSync(dir, { force: true, recursive: true }));
  mkdirSync(join(dir, "demo"));
  const path = join(dir, "demo", "SKILL.md");
  const write = (header, body = "Instructions") =>
    writeFileSync(path, `---\n${header}\n---\n${body}`);
  expect(skillErrors(dir).join()).toContain("not discovered");
  const header = "name: demo\ndescription: Try a demo";
  write(header);
  expect(skillErrors(dir)).toEqual([]);
  write("description: Try a demo");
  expect(skillErrors(dir).join()).toContain("directory name");
  write("name: demo");
  expect(skillErrors(dir).length).toBeGreaterThan(0);
  write(`${header}\ndisable-model-invocation: "false"`);
  expect(skillErrors(dir).join()).toContain("must be boolean");
  write(header, "");
  expect(skillErrors(dir).join()).toContain("missing instructions");
});
