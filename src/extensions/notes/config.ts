import { Effect, Schema } from "effect";

import {
  decodeSettingsBlockEffect,
  hasSettingsBlock,
  type SettingsDecodeError,
} from "../../packages/pi/settings/settings";

export const NOTES_SETTINGS_KEY = "notes";

const AbsolutePathSchema = Schema.String.check(Schema.isPattern(/^(?:\/|[A-Za-z]:[\\/]).+/));

export const NotesSettingsSchema = Schema.Struct({
  provider: Schema.String.check(Schema.isMinLength(1)),
  vaultPath: Schema.optionalKey(AbsolutePathSchema),
});

export type NotesSettings = typeof NotesSettingsSchema.Type;

export function loadNotesSettingsEffect(
  settings: unknown,
): Effect.Effect<NotesSettings | null, SettingsDecodeError> {
  if (!hasSettingsBlock(settings, NOTES_SETTINGS_KEY)) return Effect.succeed(null);
  return decodeSettingsBlockEffect(settings, NOTES_SETTINGS_KEY, NotesSettingsSchema);
}
