/** LSP base-protocol Content-Length framing over stdio. */

const HEADER_SEPARATOR = Buffer.from("\r\n\r\n", "ascii");

export interface LspMessage {
  jsonrpc: "2.0";
  id?: number | string | null;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export function serializeMessage(msg: LspMessage): Buffer {
  const body = JSON.stringify(msg);
  const header = `Content-Length: ${Buffer.byteLength(body, "utf8")}\r\n\r\n`;
  return Buffer.concat([Buffer.from(header, "ascii"), Buffer.from(body, "utf8")]);
}

export class LspParser {
  private partialHeader: Buffer | undefined;
  private remainingBody: number | null = null;
  private bodyChunks: Buffer[] = [];
  readonly onMessage: (msg: LspMessage) => void;

  constructor(onMessage: (msg: LspMessage) => void) {
    this.onMessage = onMessage;
  }

  push(chunk: Buffer | string): void {
    let data = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk;
    while (data.length > 0) {
      if (this.remainingBody === null) {
        const remainder = this.readHeader(data);
        if (remainder === undefined) return;
        data = remainder;
        if (this.remainingBody === null) continue;
      }

      const take = Math.min(data.length, this.remainingBody);
      if (take > 0) this.bodyChunks.push(data.subarray(0, take));
      this.remainingBody -= take;
      if (this.remainingBody > 0) return;

      data = data.subarray(take);
      // Assemble once after all bytes arrive, so split UTF-8 sequences decode together.
      const body =
        this.bodyChunks.length === 1 ? this.bodyChunks[0] : Buffer.concat(this.bodyChunks);
      this.bodyChunks = [];
      this.remainingBody = null;
      try {
        this.onMessage(JSON.parse(body.toString("utf8")) as LspMessage);
      } catch {
        // A malformed frame must not block later frames already in the chunk.
      }
    }
  }

  private readHeader(data: Buffer): Buffer | undefined {
    const buffered = this.partialHeader ? Buffer.concat([this.partialHeader, data]) : data;
    const end = buffered.indexOf(HEADER_SEPARATOR);
    if (end === -1) {
      this.partialHeader = buffered;
      return undefined;
    }
    this.partialHeader = undefined;
    this.remainingBody = parseContentLength(buffered.toString("ascii", 0, end));
    return buffered.subarray(end + HEADER_SEPARATOR.length);
  }
}

function parseContentLength(header: string): number | null {
  for (const line of header.split("\r\n")) {
    if (!line.toLowerCase().startsWith("content-length:")) continue;
    const value = parseInt(line.slice("content-length:".length).trim(), 10);
    return isNaN(value) || value < 0 ? null : value;
  }
  return null;
}
