import * as crypto from "node:crypto";

// Shuffles, flip ids, tokens, bot ids and single numbers; the same order as `rng.rs`.
const STREAM_BY_SIZE = new Map([[16_384, 0], [22_272, 1], [24, 2], [8, 3]]);

let streams: Buffer[][] = [[], [], [], [], []];

export function randomBytes(size: number): Buffer {
  const bytes = crypto.randomBytes(size);
  const stream = STREAM_BY_SIZE.get(size);
  if (stream === undefined) throw new Error(`no stream for ${size} random bytes`);
  streams[stream]!.push(Buffer.from(bytes));
  return bytes;
}

export function random(): number {
  const value = Math.random();
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleLE(value);
  streams[4]!.push(bytes);
  return value;
}

export function takeTape(): Buffer[] | undefined {
  if (streams.every((parts) => parts.length === 0)) return undefined;
  const taken = streams.map((parts) => Buffer.concat(parts));
  streams = [[], [], [], [], []];
  return taken;
}
