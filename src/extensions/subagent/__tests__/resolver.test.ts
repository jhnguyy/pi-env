import { realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Result } from "effect";
import { describe, expect, it } from "vitest";
import * as Resolver from "../resolver";
import * as TempDir from "../../../packages/test-support/temp-dir";
// Invalid paths must fail before native child initialization.
describe("subagent cwd validation", () => {
  it("canonicalizes explicit and implicit cwd, validating only explicit paths", () => {
    const dir = TempDir.forTestSync("pi-subagent-cwd-");
    const alias = join(dir, "alias");
    symlinkSync(dir, alias, "dir");
    expect(Resolver.resolveEffectiveCwd(alias, "/missing/default")).toEqual(
      Result.succeed(realpathSync(dir)),
    );
    expect(Resolver.resolveEffectiveCwd(undefined, alias)).toEqual(
      Result.succeed(realpathSync(dir)),
    );
    expect(Resolver.resolveEffectiveCwd("relative", dir)).toEqual(
      Result.fail('Invalid cwd: "relative" is not an absolute path.'),
    );
    const file = join(dir, "file");
    writeFileSync(file, "x");
    expect(Resolver.resolveEffectiveCwd(file, dir)).toEqual(
      Result.fail(`Invalid cwd: "${file}" is not a directory.`),
    );
    expect(Resolver.resolveEffectiveCwd(undefined, "/missing/default")).toEqual(
      Result.succeed("/missing/default"),
    );
  });
});
