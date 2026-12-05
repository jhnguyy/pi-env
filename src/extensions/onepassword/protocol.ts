export const BrokerEnv = {
  Socket: "PI_ENV_OP_BROKER",
  Token: "PI_ENV_OP_BROKER_TOKEN",
} as const;

export const FrameType = { Stdout: 1, Stderr: 2, Exit: 3 } as const;
export type FrameType = (typeof FrameType)[keyof typeof FrameType];

/** First line the client sends; raw stdin follows until the client half-closes. */
export interface BrokerRequest {
  readonly token: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Record<string, string>;
}

export interface BrokerExit {
  readonly code: number;
}

export function encodeFrame(type: FrameType, payload: Uint8Array): Buffer {
  const header = Buffer.alloc(5);
  header.writeUInt8(type, 0);
  header.writeUInt32BE(payload.byteLength, 1);
  return Buffer.concat([header, payload]);
}

/** Accumulates socket chunks and yields complete frames. */
export class FrameReader {
  #pending = Buffer.alloc(0);

  *push(chunk: Buffer): Generator<{ type: number; payload: Buffer }> {
    this.#pending = Buffer.concat([this.#pending, chunk]);
    while (this.#pending.length >= 5) {
      const length = this.#pending.readUInt32BE(1);
      if (this.#pending.length < 5 + length) return;
      yield { type: this.#pending.readUInt8(0), payload: this.#pending.subarray(5, 5 + length) };
      this.#pending = this.#pending.subarray(5 + length);
    }
  }
}
