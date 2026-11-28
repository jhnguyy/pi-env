import { it } from "@effect/vitest";
import { Effect } from "effect";
import {
  existsSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { updateGlobalSettingsBlockEffect, type SettingsEnv } from "../_shared/settings";

const temporaryDirectory = () =>
  Effect.acquireRelease(
    Effect.try(() => mkdtempSync(join(tmpdir(), "pi-settings-"))),
    (directory) => Effect.sync(() => rmSync(directory, { recursive: true, force: true })),
  );

function settingsEnv(globalSettingsPath: () => string): SettingsEnv {
  return {
    globalSettingsPath,
    projectSettingsPath: () => {
      throw new Error("global updates must not resolve project settings");
    },
    readFile: readFileSync,
  };
}

describe("global settings persistence", () => {
  it.effect(
    "resolves the destination only when run and persists each execution to its current path",
    () =>
      Effect.gen(function* () {
        const directory = yield* temporaryDirectory();
        let path = join(directory, "first.json");
        let resolutions = 0;
        const update = updateGlobalSettingsBlockEffect(
          "tool",
          { enabled: true },
          settingsEnv(() => {
            resolutions++;
            return path;
          }),
        );

        expect(resolutions).toBe(0);
        expect(existsSync(path)).toBe(false);
        yield* update;
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ tool: { enabled: true } });
        expect(existsSync(`${path}.lock`)).toBe(false);

        path = join(directory, "second.json");
        writeFileSync(path, JSON.stringify({ unrelated: 1, tool: { keep: true, enabled: false } }));
        yield* update;
        expect(resolutions).toBe(2);
        expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
          unrelated: 1,
          tool: { keep: true, enabled: true },
        });
        expect(existsSync(`${path}.lock`)).toBe(false);
      }),
  );

  it.effect("preserves invalid settings and releases the lock before a corrected retry", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory();
      const path = join(directory, "settings.json");
      const original = JSON.stringify({ tool: "invalid" });
      writeFileSync(path, original);
      const update = updateGlobalSettingsBlockEffect(
        "tool",
        { enabled: true },
        settingsEnv(() => path),
      );

      const result = yield* Effect.result(update);
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "SettingsDecodeError", source: "global", path, key: "tool" },
      });
      expect(readFileSync(path, "utf8")).toBe(original);
      expect(existsSync(`${path}.lock`)).toBe(false);

      writeFileSync(path, "{}");
      yield* update;
      expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ tool: { enabled: true } });
      expect(existsSync(`${path}.lock`)).toBe(false);
    }),
  );

  it.effect("refuses managed symlinks without changing the target or retaining a lock", () =>
    Effect.gen(function* () {
      const directory = yield* temporaryDirectory();
      const target = join(directory, "managed.json");
      const path = join(directory, "settings.json");
      writeFileSync(target, "{}");
      symlinkSync(target, path);

      const result = yield* Effect.result(
        updateGlobalSettingsBlockEffect(
          "tool",
          { enabled: true },
          settingsEnv(() => path),
        ),
      );
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "SettingsWriteError", path },
      });
      expect(readFileSync(target, "utf8")).toBe("{}");
      expect(lstatSync(path).isSymbolicLink()).toBe(true);
      expect(existsSync(`${path}.lock`)).toBe(false);
    }),
  );
});
