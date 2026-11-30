type Chunk = string | (() => string);

function* linesOf(chunk: string) {
  let start = 0;
  for (let end = chunk.indexOf("\n"); end !== -1; end = chunk.indexOf("\n", start)) {
    yield chunk.slice(start, end);
    start = end + 1;
  }
  yield chunk.slice(start);
}

/** Keep complete lines within the text budget; the caller reserves room for the notice. */
export function compactText(
  chunks: Iterable<Chunk>,
  limit: { bytes: number; lines: number },
  notice: string,
): string {
  let bytes = 0;
  const retained: string[] = [];
  for (const chunk of chunks) {
    if (retained.length === limit.lines || bytes === limit.bytes) {
      return retained.join("\n") + notice;
    }
    for (const line of linesOf(typeof chunk === "string" ? chunk : chunk())) {
      bytes += Buffer.byteLength(line, "utf8") + (retained.length > 0 ? 1 : 0);
      if (retained.length === limit.lines || bytes > limit.bytes) {
        return retained.join("\n") + notice;
      }
      retained.push(line);
    }
  }
  return retained.join("\n");
}
