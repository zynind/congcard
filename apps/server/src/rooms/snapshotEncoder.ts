import { Protocol, getMessageBytes } from "@colyseus/core";
import {
  buildFullSnapshotFromFrame,
  chaosSelectableCard,
  type BroadcastFrame
} from "../engine/game.js";

export interface FullSnapshotEncoder {
  encodeFor(playerId?: string): Uint8Array;
}

interface EncodedMapPart {
  count: number;
  body: Uint8Array;
}

const PROBE_EMPTY_MAP = getMessageBytes.raw(Protocol.ROOM_DATA, "state", {});
const STATE_PREFIX_LEN = computePrefixLen(PROBE_EMPTY_MAP);
const STATE_PREFIX = PROBE_EMPTY_MAP.subarray(0, STATE_PREFIX_LEN);
// MsgPack fixstr(7) "players": 0xa7 + ASCII "players"
const PLAYERS_KEY_BYTES = new Uint8Array([0xa7, 0x70, 0x6c, 0x61, 0x79, 0x65, 0x72, 0x73]);

function computePrefixLen(emptyMapMsg: Uint8Array): number {
  // Room data header is: [Protocol.ROOM_DATA, fixstr("state")] = 7 bytes;
  // verify against the encoded empty map payload (fixmap 0x80 or map16 0xde 0x00 0x00).
  if (emptyMapMsg.byteLength === 8 && emptyMapMsg[7] === 0x80) return 7;
  if (emptyMapMsg.byteLength === 10 && emptyMapMsg[7] === 0xde && emptyMapMsg[8] === 0 && emptyMapMsg[9] === 0) return 7;
  return -1;
}

function encodeMapPart(obj: Record<string, unknown>): EncodedMapPart | null {
  if (STATE_PREFIX_LEN < 0) return null;
  const raw = getMessageBytes.raw(Protocol.ROOM_DATA, "state", obj);
  if (raw.byteLength <= STATE_PREFIX_LEN) return null;
  const tag = raw[STATE_PREFIX_LEN]!;
  if ((tag & 0xf0) === 0x80) {
    return { count: tag & 0x0f, body: raw.subarray(STATE_PREFIX_LEN + 1) };
  }
  if (tag === 0xde && raw.byteLength >= STATE_PREFIX_LEN + 3) {
    const count = (raw[STATE_PREFIX_LEN + 1]! << 8) | raw[STATE_PREFIX_LEN + 2]!;
    return { count, body: raw.subarray(STATE_PREFIX_LEN + 3) };
  }
  if (tag === 0xdf && raw.byteLength >= STATE_PREFIX_LEN + 5) {
    const count =
      ((raw[STATE_PREFIX_LEN + 1]! << 24) |
        (raw[STATE_PREFIX_LEN + 2]! << 16) |
        (raw[STATE_PREFIX_LEN + 3]! << 8) |
        raw[STATE_PREFIX_LEN + 4]!) >>>
      0;
    return { count, body: raw.subarray(STATE_PREFIX_LEN + 5) };
  }
  return null;
}

function encodeSingleValue(value: unknown): Uint8Array | null {
  if (STATE_PREFIX_LEN < 0) return null;
  const raw = getMessageBytes.raw(Protocol.ROOM_DATA, "state", [value]);
  if (raw.byteLength <= STATE_PREFIX_LEN + 1 || raw[STATE_PREFIX_LEN] !== 0x91) return null;
  return raw.subarray(STATE_PREFIX_LEN + 1);
}

function encodePlayersArrayHeader(len: number): Uint8Array | null {
  if (len <= 15) {
    const out = new Uint8Array(PLAYERS_KEY_BYTES.byteLength + 1);
    out.set(PLAYERS_KEY_BYTES, 0);
    out[PLAYERS_KEY_BYTES.byteLength] = 0x90 | len;
    return out;
  }
  if (len <= 0xffff) {
    const out = new Uint8Array(PLAYERS_KEY_BYTES.byteLength + 3);
    out.set(PLAYERS_KEY_BYTES, 0);
    out[PLAYERS_KEY_BYTES.byteLength] = 0xdc;
    out[PLAYERS_KEY_BYTES.byteLength + 1] = (len >>> 8) & 0xff;
    out[PLAYERS_KEY_BYTES.byteLength + 2] = len & 0xff;
    return out;
  }
  return null;
}

/**
 * Encodes per-client full "state" frames by serializing shared public entries
 * and per-player opposite-hand payloads ONCE per BroadcastFrame, then stitching
 * valid MsgPack bytes per socket via memcpy instead of re-encoding the entire
 * snapshot N times.
 */
export function createFullSnapshotEncoder(frame: BroadcastFrame): FullSnapshotEncoder {
  let initialized = false;
  let fallbackOnly = STATE_PREFIX_LEN < 0;

  let corePart: EncodedMapPart | null = null;
  let sharedChaosPart: EncodedMapPart | null = null;
  let sharedDrawPart: EncodedMapPart | null = null;

  // Opposite-hand player array stitching state (Flip / Peek).
  let playersHeader: Uint8Array | null = null;
  let allOppItemsBuf: Uint8Array | null = null;
  let oppOffsets: Int32Array | null = null;
  let basePlayerCache: Array<Uint8Array | undefined> | null = null;
  let spectatorCache: Uint8Array | null = null;

  const init = (): void => {
    if (initialized) return;
    initialized = true;
    if (fallbackOnly) return;

    const coreObj: Record<string, unknown> = frame.hasOppositeHands
      ? (frame.sharedBase as unknown as Record<string, unknown>)
      : ({ ...frame.sharedBase, players: frame.playersWithAllOpposite } as unknown as Record<string, unknown>);
    corePart = encodeMapPart(coreObj);
    if (!corePart) {
      fallbackOnly = true;
      return;
    }

    if (frame.sharedPendingChaosBase) {
      sharedChaosPart = encodeMapPart({ pendingChaos: frame.sharedPendingChaosBase });
      if (!sharedChaosPart) {
        fallbackOnly = true;
        return;
      }
    }

    if (frame.sharedPendingDrawOther) {
      sharedDrawPart = encodeMapPart({ pendingDraw: frame.sharedPendingDrawOther });
      if (!sharedDrawPart) {
        fallbackOnly = true;
        return;
      }
    }

    if (frame.hasOppositeHands) {
      const players = frame.playersWithAllOpposite;
      const count = players.length;
      playersHeader = encodePlayersArrayHeader(count);
      if (!playersHeader) {
        fallbackOnly = true;
        return;
      }
      const chunks = new Array<Uint8Array>(count);
      const offsets = new Int32Array(count + 1);
      let total = 0;
      for (let i = 0; i < count; i += 1) {
        const item = encodeSingleValue(players[i]);
        if (!item) {
          fallbackOnly = true;
          return;
        }
        chunks[i] = item;
        offsets[i] = total;
        total += item.byteLength;
      }
      offsets[count] = total;
      const packed = new Uint8Array(total);
      for (let i = 0; i < count; i += 1) {
        packed.set(chunks[i]!, offsets[i]!);
      }
      allOppItemsBuf = packed;
      oppOffsets = offsets;
      basePlayerCache = new Array<Uint8Array | undefined>(count);
    }
  };

  const fallbackEncode = (playerId?: string): Uint8Array =>
    getMessageBytes.raw(Protocol.ROOM_DATA, "state", buildFullSnapshotFromFrame(frame, playerId));

  return {
    encodeFor(playerId?: string): Uint8Array {
      init();
      if (fallbackOnly || !corePart) {
        return fallbackEncode(playerId);
      }

      const selfIdx = playerId ? frame.playerIndexById.get(playerId) : undefined;
      const selfState = playerId ? frame.buildSelfState(playerId) : undefined;
      if (
        selfIdx === undefined &&
        !selfState &&
        (!playerId || (playerId !== frame.pendingChaosChooserId && playerId !== frame.pendingDrawPlayerId)) &&
        spectatorCache
      ) {
        return spectatorCache;
      }
      const selfPart = selfState ? encodeMapPart({ self: selfState }) : null;
      if (selfState && !selfPart) return fallbackEncode(playerId);

      let chaosPart = sharedChaosPart;
      if (
        frame.sharedPendingChaosBase &&
        playerId &&
        playerId === frame.pendingChaosChooserId &&
        frame.pendingChaosTargetId
      ) {
        const target = frame.playerById.get(frame.pendingChaosTargetId);
        if (target) {
          chaosPart = encodeMapPart({
            pendingChaos: {
              ...frame.sharedPendingChaosBase,
              selectableCards: target.hand.map(chaosSelectableCard)
            }
          });
          if (!chaosPart) return fallbackEncode(playerId);
        }
      }

      let drawPart = sharedDrawPart;
      if (frame.sharedPendingDrawOther && playerId && playerId === frame.pendingDrawPlayerId && frame.pendingDrawSelf) {
        drawPart = encodeMapPart({ pendingDraw: frame.pendingDrawSelf });
        if (!drawPart) return fallbackEncode(playerId);
      }

      let basePlayerBytes: Uint8Array | null = null;
      let playersByteLen = 0;
      let playersEntryCount = 0;
      if (frame.hasOppositeHands) {
        if (!playersHeader || !allOppItemsBuf || !oppOffsets || !basePlayerCache) {
          return fallbackEncode(playerId);
        }
        playersEntryCount = 1;
        if (selfIdx !== undefined) {
          let cached = basePlayerCache[selfIdx];
          if (!cached) {
            const encoded = encodeSingleValue(frame.basePlayers[selfIdx]);
            if (!encoded) return fallbackEncode(playerId);
            cached = encoded;
            basePlayerCache[selfIdx] = encoded;
          }
          basePlayerBytes = cached;
          const prefixLen = oppOffsets[selfIdx]!;
          const suffixLen = allOppItemsBuf.byteLength - oppOffsets[selfIdx + 1]!;
          playersByteLen = playersHeader.byteLength + prefixLen + basePlayerBytes.byteLength + suffixLen;
        } else {
          playersByteLen = playersHeader.byteLength + allOppItemsBuf.byteLength;
        }
      }

      const totalEntries =
        corePart.count +
        playersEntryCount +
        (selfPart ? selfPart.count : 0) +
        (chaosPart ? chaosPart.count : 0) +
        (drawPart ? drawPart.count : 0);

      if (totalEntries > 0xffff) return fallbackEncode(playerId);

      const totalBytes =
        STATE_PREFIX_LEN +
        3 + // 0xde + uint16BE
        corePart.body.byteLength +
        playersByteLen +
        (selfPart ? selfPart.body.byteLength : 0) +
        (chaosPart ? chaosPart.body.byteLength : 0) +
        (drawPart ? drawPart.body.byteLength : 0);

      const out = new Uint8Array(totalBytes);
      out.set(STATE_PREFIX, 0);
      let cursor = STATE_PREFIX_LEN;
      out[cursor++] = 0xde;
      out[cursor++] = (totalEntries >>> 8) & 0xff;
      out[cursor++] = totalEntries & 0xff;

      out.set(corePart.body, cursor);
      cursor += corePart.body.byteLength;

      if (frame.hasOppositeHands && playersHeader && allOppItemsBuf && oppOffsets) {
        out.set(playersHeader, cursor);
        cursor += playersHeader.byteLength;
        if (selfIdx !== undefined && basePlayerBytes) {
          const start = oppOffsets[selfIdx]!;
          const end = oppOffsets[selfIdx + 1]!;
          if (start > 0) {
            out.set(allOppItemsBuf.subarray(0, start), cursor);
            cursor += start;
          }
          out.set(basePlayerBytes, cursor);
          cursor += basePlayerBytes.byteLength;
          if (end < allOppItemsBuf.byteLength) {
            out.set(allOppItemsBuf.subarray(end), cursor);
            cursor += allOppItemsBuf.byteLength - end;
          }
        } else {
          out.set(allOppItemsBuf, cursor);
          cursor += allOppItemsBuf.byteLength;
        }
      }

      if (selfPart) {
        out.set(selfPart.body, cursor);
        cursor += selfPart.body.byteLength;
      }
      if (chaosPart) {
        out.set(chaosPart.body, cursor);
        cursor += chaosPart.body.byteLength;
      }
      if (drawPart) {
        out.set(drawPart.body, cursor);
      }

      if (selfIdx === undefined && !selfState && chaosPart === sharedChaosPart && drawPart === sharedDrawPart) {
        spectatorCache = out;
      }

      return out;
    }
  };
}
