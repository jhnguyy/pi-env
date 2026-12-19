import { it } from "@effect/vitest";
import { Effect, Schema } from "effect";
import { describe, expect } from "vitest";
import {
  SettingsDecodeError,
  SettingsSource,
  booleanSetting,
  decodeSettingsBlockEffect,
  decodeSettingsBlockSync,
  hasSettingsBlock,
} from "../settings";

describe("settings boundary", () => {
  it.effect("treats absent blocks as empty objects", () =>
    Effect.gen(function* () {
      const schema = Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) });

      expect(hasSettingsBlock({}, "tool")).toBe(false);
      expect(hasSettingsBlock({ tool: undefined }, "tool")).toBe(false);
      expect(yield* decodeSettingsBlockEffect({}, "tool", schema)).toEqual({});
    }),
  );

  it.effect("decodes valid extension blocks from effective settings", () =>
    Effect.gen(function* () {
      const schema = Schema.Struct({
        enabled: Schema.Boolean,
        count: Schema.optionalKey(Schema.Int),
      });

      expect(hasSettingsBlock({ tool: { enabled: true } }, "tool")).toBe(true);
      expect(
        yield* decodeSettingsBlockEffect({ tool: { enabled: true, count: 2 } }, "tool", schema),
      ).toEqual({
        enabled: true,
        count: 2,
      });
    }),
  );

  it.effect(
    "rejects non-object root settings and non-object blocks as effective decode errors",
    () =>
      Effect.gen(function* () {
        const schema = Schema.Struct({ enabled: Schema.optionalKey(Schema.Boolean) });
        const badRoot = yield* Effect.result(decodeSettingsBlockEffect("invalid", "tool", schema));
        const badBlock = yield* Effect.result(
          decodeSettingsBlockEffect({ tool: "invalid" }, "tool", schema),
        );

        expect(badRoot._tag).toBe("Failure");
        if (badRoot._tag === "Failure") {
          expect(badRoot.failure).toBeInstanceOf(SettingsDecodeError);
          expect(badRoot.failure).toMatchObject({
            _tag: "SettingsDecodeError",
            source: SettingsSource.Effective,
            key: "tool",
          });
        }
        expect(badBlock._tag).toBe("Failure");
        if (badBlock._tag === "Failure") {
          expect(badBlock.failure).toBeInstanceOf(SettingsDecodeError);
          expect(badBlock.failure).toMatchObject({
            _tag: "SettingsDecodeError",
            source: SettingsSource.Effective,
            key: "tool",
          });
        }
      }),
  );

  it.effect("reports schema-invalid blocks with key and effective source", () =>
    Effect.gen(function* () {
      const result = yield* Effect.result(
        decodeSettingsBlockEffect(
          { tool: { enabled: "yes" } },
          "tool",
          Schema.Struct({ enabled: Schema.Boolean }),
        ),
      );

      expect(result._tag).toBe("Failure");
      if (result._tag === "Failure")
        expect(result.failure).toMatchObject({
          _tag: "SettingsDecodeError",
          source: SettingsSource.Effective,
          key: "tool",
        });
    }),
  );

  it("supports sync decoding and boolean environment overrides", () => {
    expect(
      decodeSettingsBlockSync(
        { tool: { enabled: true } },
        "tool",
        Schema.Struct({ enabled: Schema.Boolean }),
      ),
    ).toEqual({ enabled: true });
    expect(booleanSetting(true, "false", true)).toBe(false);
    expect(booleanSetting(false, undefined, true)).toBe(false);
    expect(booleanSetting(undefined, undefined, true)).toBe(true);
  });
});
