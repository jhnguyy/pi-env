import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
