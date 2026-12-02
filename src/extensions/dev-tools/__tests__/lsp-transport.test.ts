import { describe, expect, it } from "vitest";
import { serializeMessage, LspParser, type LspMessage } from "../lsp-transport";

describe("LspTransport", () => {
  // ─── serializeMessage ─────────────────────────────────────────────────────

  describe("serializeMessage", () => {
    it("preserves a Unicode payload with byte-correct Content-Length framing", () => {
      const msg: LspMessage = { jsonrpc: "2.0", id: 3, result: { contents: "こんにちは" } };
      const buf = serializeMessage(msg);
      const headerEnd = buf.indexOf("\r\n\r\n");
      expect(headerEnd).toBeGreaterThan(0);
      const body = buf.subarray(headerEnd + 4);

      const declaredLength = buf
        .toString("ascii", 0, headerEnd)
        .match(/Content-Length: (\d+)/)?.[1];
      expect(declaredLength).toBe(String(body.length));
      expect(JSON.parse(body.toString("utf8"))).toEqual(msg);
    });
  });

  // ─── LspParser ───────────────────────────────────────────────────────────

  describe("LspParser", () => {
    function collectMessages(chunks: Array<Buffer | string>): LspMessage[] {
      const msgs: LspMessage[] = [];
      const parser = new LspParser((m) => msgs.push(m));
      for (const chunk of chunks) parser.push(chunk);
      return msgs;
    }

    it("parses a single complete message", () => {
      const msg: LspMessage = { jsonrpc: "2.0", id: 1, method: "textDocument/didOpen" };
      const msgs = collectMessages([serializeMessage(msg)]);
      expect(msgs.length).toBe(1);
      expect(msgs[0]).toEqual(msg);
    });

    it("parses two messages in one chunk", () => {
      const m1: LspMessage = { jsonrpc: "2.0", id: 1, method: "initialize" };
      const m2: LspMessage = { jsonrpc: "2.0", id: 2, result: null };
      const combined = Buffer.concat([serializeMessage(m1), serializeMessage(m2)]);
      const msgs = collectMessages([combined]);
      expect(msgs.length).toBe(2);
      expect(msgs[0]).toEqual(m1);
      expect(msgs[1]).toEqual(m2);
    });

    it("assembles a fragmented response and continues into the next frame", () => {
      const response: LspMessage = { jsonrpc: "2.0", id: 5, result: "語".repeat(50_000) };
      const next: LspMessage = { jsonrpc: "2.0", id: 6, result: null };
      const frame = serializeMessage(response);
      const following = serializeMessage(next);
      const split = frame.indexOf("語") + 1; // Split inside a multibyte character.
      const msgs: LspMessage[] = [];
      const parser = new LspParser((message) => msgs.push(message));
      parser.push(frame.subarray(0, split));
      parser.push(frame.subarray(split, split + 65_536));
      expect(msgs).toEqual([]);
      parser.push(Buffer.concat([frame.subarray(split + 65_536), following.subarray(0, 13)]));
      expect(msgs).toEqual([response]);
      parser.push(following.subarray(13));
      expect(msgs).toEqual([response, next]);
    });

    it("handles a message split byte-by-byte", () => {
      const msg: LspMessage = { jsonrpc: "2.0", id: 99, result: { hover: true } };
      const buf = serializeMessage(msg);
      const chunks: Buffer[] = [];
      for (let i = 0; i < buf.length; i++) chunks.push(buf.subarray(i, i + 1));
      const msgs = collectMessages(chunks);
      expect(msgs.length).toBe(1);
      expect(msgs[0]).toEqual(msg);
    });

    it("skips malformed JSON body", () => {
      const good: LspMessage = { jsonrpc: "2.0", id: 10, method: "ok" };
      const badBody = "{not valid}";
      const badHeader = `Content-Length: ${Buffer.byteLength(badBody, "utf8")}\r\n\r\n`;
      const badBuf = Buffer.concat([Buffer.from(badHeader, "ascii"), Buffer.from(badBody, "utf8")]);

      const msgs: LspMessage[] = [];
      const parser = new LspParser((m) => msgs.push(m));
      parser.push(badBuf);
      parser.push(serializeMessage(good));
      // bad message skipped, good one still parsed
      expect(msgs.length).toBe(1);
      expect(msgs[0]).toEqual(good);
    });
  });
});
