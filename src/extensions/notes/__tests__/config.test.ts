import { it } from "@effect/vitest";
import { Effect } from "effect";
import { describe, expect } from "vitest";

import { loadNotesSettingsEffect } from "../config";
import { SettingsDecodeError } from "../../../packages/pi/settings/settings";

describe("notes settings", () => {
  it.effect("leaves the extension inactive when notes settings are absent", () =>
    Effect.gen(function* () {
      expect(yield* loadNotesSettingsEffect({})).toBeNull();
    }),
  );

  it.effect("decodes an absolute Obsidian vault path", () =>
    Effect.gen(function* () {
      const settings = yield* loadNotesSettingsEffect({
        notes: { provider: "obsidian", vaultPath: "/vault" },
      });

      expect(settings).toEqual({ provider: "obsidian", vaultPath: "/vault" });
    }),
  );

  it.effect("accepts external provider selection without provider-specific settings", () =>
    Effect.gen(function* () {
      expect(yield* loadNotesSettingsEffect({ notes: { provider: "notes-assistant" } })).toEqual({
        provider: "notes-assistant",
      });
    }),
  );

  it.effect("rejects empty provider IDs and relative Obsidian vault paths", () =>
    Effect.gen(function* () {
      const provider = yield* Effect.result(loadNotesSettingsEffect({ notes: { provider: "" } }));
      const path = yield* Effect.result(
        loadNotesSettingsEffect({
          notes: { provider: "obsidian", vaultPath: "relative/vault" },
        }),
      );

      expect(provider._tag).toBe("Failure");
      if (provider._tag === "Failure") expect(provider.failure).toBeInstanceOf(SettingsDecodeError);
      expect(path._tag).toBe("Failure");
      if (path._tag === "Failure") expect(path.failure).toBeInstanceOf(SettingsDecodeError);
    }),
  );
});
