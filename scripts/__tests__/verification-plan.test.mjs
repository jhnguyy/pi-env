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
      "src/packages/pi/settings/policy.json",
      "src/packages/pi/settings/value.ts",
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
    "src/packages/pi/settings/policy.json",
  ]);
});

it("suggests a single store-independent flake check even for a lock-only change", () => {
  const commands = additionalVerificationCommands(["flake.lock"]);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatch(/^nix flake check /);
  expect(commands[0]).toContain("--no-build");
  expect(commands[0]).toContain("--store dummy://");
  expect(additionalVerificationCommands(["flake.nix", "nix/toolchain.nix"])).toEqual(commands);
  expect(additionalVerificationCommands(["README.md", "docs/nix/setup.md"])).toEqual([]);
});
