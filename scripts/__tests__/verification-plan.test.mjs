import { expect, it } from "vitest";
import { additionalVerificationCommands, unqualifiedGlobalInputs } from "../verification-plan.mjs";

it("reports global runtime inputs without treating documentation or component source as global", () => {
  expect(
    unqualifiedGlobalInputs([
      "README.md",
      "docs/conventions/testing.md",
      "vitest.config.ts",
      "package.json",
      "nub.lock",
      "tsconfig.json",
      "pi-build.config.json",
      "Dockerfile",
      "nix/packages.nix",
      ".github/workflows/verify.yml",
      "extensions/_shared/policy.json",
      "extensions/_shared/value.ts",
      "src/feature/value.ts",
    ]),
  ).toEqual([
    "vitest.config.ts",
    "package.json",
    "nub.lock",
    "tsconfig.json",
    "pi-build.config.json",
    "Dockerfile",
    "nix/packages.nix",
    ".github/workflows/verify.yml",
    "extensions/_shared/policy.json",
  ]);
});

it("suggests opt-in coverage for setup shell changes and extension fixtures", () => {
  expect(
    additionalVerificationCommands([
      "setup/configure.sh",
      "setup/runtime.mjs",
      "extensions/subagent/__tests__/fixtures/usage.ts",
      "extensions/subagent/__tests__/fixtures/job-lifetime.ts",
      "extensions/subagent/index.ts",
    ]),
  ).toEqual([
    "nub run test:setup",
    "nub run test:integration extensions/subagent",
    "nub run test:workflows extensions/subagent",
  ]);
  expect(additionalVerificationCommands(["extensions/subagent/index.ts"])).toEqual([]);
});
