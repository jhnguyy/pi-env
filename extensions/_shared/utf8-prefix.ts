const encoder = new TextEncoder();

/** Take the longest prefix that fits without splitting a code point. */
export function utf8Prefix(text: string, maxBytes: number) {
  // Three bytes per UTF-16 code unit is enough even for unpaired surrogates.
  const buffer = new Uint8Array(Math.min(text.length * 3, maxBytes));
  const { read, written } = encoder.encodeInto(text, buffer);
  return { text: text.slice(0, read), bytes: written, truncated: read < text.length };
}
