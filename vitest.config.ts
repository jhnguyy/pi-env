import { realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { defineConfig } from "vitest/config";

const testRoots = [
  "src/**/__tests__/**/*.test.ts",
  "scripts/__tests__/**/*.test.mjs",
  "setup/__tests__/**/*.test.mjs",
];
const integrationTestRoots = [
  "src/**/__tests__/**/*.integration.test.ts",
  "scripts/__tests__/**/*.integration.test.mjs",
  "setup/__tests__/**/*.integration.test.mjs",
];

export default defineConfig({
  test: {
    project: ["unit"],
    reporters: process.env.PI_ENV_TEST_REPORT
      ? [
          "default",
          ["junit", { outputFile: process.env.PI_ENV_TEST_REPORT, includeConsoleOutput: false }],
        ]
      : ["default"],
    pool: "forks",
    // Keep automatic test-file fan-out independent of the host CPU count.
    fileParallelism: false,
    // Global inputs require explicit full verification, not an implicit local suite expansion.
    forceRerunTriggers: [],
    testTimeout: 30_000,
    env: { TMPDIR: realpathSync(tmpdir()) },
    exclude: ["**/node_modules/**", "**/dist/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          testTimeout: 5_000,
          include: testRoots,
          exclude: [
            "**/e2e.test.ts",
            "**/*.e2e.test.ts",
            "**/*.integration.test.ts",
            "**/*.integration.test.mjs",
          ],
        },
      },
      {
        extends: true,
        test: {
          name: "integration",
          include: integrationTestRoots,
        },
      },
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["src/extensions/**/__tests__/e2e.test.ts"],
        },
      },
      {
        extends: true,
        test: {
          name: "real-workspace-canary",
          include: ["src/extensions/dev-tools/__tests__/real-workspace-canary.e2e.test.ts"],
        },
      },
    ],
  },
});
