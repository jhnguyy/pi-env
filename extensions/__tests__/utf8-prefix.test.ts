import { expect, it } from "vitest";
import { utf8Prefix } from "../_shared/utf8-prefix";

it.each([
  { limit: 7, text: "a�", bytes: 4, truncated: true },
  { limit: 8, text: "a�😀", bytes: 8, truncated: true },
  { limit: 9, text: "a�😀z", bytes: 9, truncated: false },
])("keeps the longest complete UTF-8 prefix within $limit bytes", ({ limit, ...expected }) => {
  expect(utf8Prefix("a�😀z", limit)).toEqual(expected);
});
