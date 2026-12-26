import { Protocol, getMessageBytes } from "@colyseus/core";
import { pack } from "msgpackr";
import type {
  Card,
  EmoteMessage,
  GameLogEntry,
  GameSnapshotDelta,
  OpponentCardFace,
  OppositeHandPatch,
  PlayerDelta,
  PresentationEvent,
  PrivatePlayerState,
  PublicPlayer,
  PublicViewer,
  RoomSettings,
  SelfHandPatch
} from "@congcard/shared/protocol";
import {
  buildFullSnapshotFromFrame,
  chaosSelectableCard,
  type BroadcastFrame
} from "../engine/game.js";

export interface FullSnapshotEncoder {
  encodeFor(playerId?: string): Uint8Array;
}

// --- Static MsgPack framing headers verified against @colyseus/core ---
const PROBE_STATE = getMessageBytes.raw(Protocol.ROOM_DATA, "state", {});
const PROBE_DELTA = getMessageBytes.raw(Protocol.ROOM_DATA, "state.delta", {});
const PROBE_EMOTE = getMessageBytes.raw(Protocol.ROOM_DATA, "chat.emote", {});

function extractPrefix(probe: Uint8Array, expectedLen: number): Uint8Array | null {
  if (probe.byteLength === expectedLen + 1 && probe[expectedLen] === 0x80) {
    return probe.subarray(0, expectedLen);
  }
  if (
    probe.byteLength === expectedLen + 3 &&
    probe[expectedLen] === 0xde &&
    probe[expectedLen + 1] === 0 &&
    probe[expectedLen + 2] === 0
  ) {
    return probe.subarray(0, expectedLen);
  }
  return null;
}

const STATE_PREFIX = extractPrefix(PROBE_STATE, 7);
const DELTA_PREFIX = extractPrefix(PROBE_DELTA, 13);
const EMOTE_PREFIX = extractPrefix(PROBE_EMOTE, 12);

const utf8Encoder = new TextEncoder();

/** Encodes a short ASCII string (<= 31 bytes) as a MsgPack fixstr once at startup. */
function fixKey(s: string): Uint8Array {
  const len = s.length;
  const out = new Uint8Array(1 + len);
  out[0] = 0xa0 | len;
  for (let i = 0; i < len; i += 1) out[i + 1] = s.charCodeAt(i);
  return out;
}

// Pre-encoded MsgPack keys for zero-overhead direct writes.
const K_ID = fixKey("id");
const K_COLOR = fixKey("color");
const K_VALUE = fixKey("value");
const K_DECK_INDEX = fixKey("deckIndex");
const K_SIDE = fixKey("side");
const K_TRACKING_ID = fixKey("trackingId");
const K_NICKNAME = fixKey("nickname");
const K_AVATAR_ID = fixKey("avatarId");
const K_SEAT = fixKey("seat");
const K_CARD_COUNT = fixKey("cardCount");
const K_SCORE = fixKey("score");
const K_CONNECTED = fixKey("connected");
const K_AWAY = fixKey("away");
const K_IS_HOST = fixKey("isHost");
const K_READY = fixKey("ready");
const K_CALLED_ONE = fixKey("calledOne");
const K_AUTO_PLAY = fixKey("autoPlay");
const K_MISSED = fixKey("missedDisconnectedTurns");
const K_PING = fixKey("ping");
const K_TEAM = fixKey("team");
const K_IS_BOT = fixKey("isBot");
const K_FINISHED_RANK = fixKey("finishedRank");
const K_CHAOS_BUSTED = fixKey("chaosBusted");
const K_OPPOSITE_HAND = fixKey("oppositeHand");
const K_OPPOSITE_HAND_PATCH = fixKey("oppositeHandPatch");
const K_ROLE = fixKey("role");
const K_HAND = fixKey("hand");
const K_DRAWN_CARD_ID = fixKey("drawnCardId");
const K_RESUME_TOKEN = fixKey("resumeToken");
const K_SEQ = fixKey("seq");
const K_FRAME_ID = fixKey("frameId");
const K_BASE_FRAME_ID = fixKey("baseFrameId");
const K_SERVER_NOW = fixKey("serverNow");
const K_CODE = fixKey("code");
const K_PHASE = fixKey("phase");
const K_SETTINGS = fixKey("settings");
const K_PLAYERS = fixKey("players");
const K_PLAYER_PATCHES = fixKey("playerPatches");
const K_VIEWERS = fixKey("viewers");
const K_SELF = fixKey("self");
const K_SELF_HAND_PATCH = fixKey("selfHandPatch");
const K_DISCARD_TOP = fixKey("discardTop");
const K_ACTIVE_COLOR = fixKey("activeColor");
const K_DIRECTION = fixKey("direction");
const K_CURRENT_PLAYER_ID = fixKey("currentPlayerId");
const K_TURN_DEADLINE = fixKey("turnDeadline");
const K_PENDING_CHALLENGE = fixKey("pendingChallenge");
const K_PENDING_STACK = fixKey("pendingStack");
const K_PENDING_BATCH_PLAY = fixKey("pendingBatchPlay");
const K_PENDING_CHAOS = fixKey("pendingChaos");
const K_PENDING_HAND_SWAP = fixKey("pendingHandSwap");
const K_PENDING_DRAW = fixKey("pendingDraw");
const K_FLIP_SIDE = fixKey("flipSide");
const K_PENDING_FLIP = fixKey("pendingFlip");
const K_ROUND_DEAL = fixKey("roundDeal");
const K_PAUSE_REASON = fixKey("pauseReason");
const K_ONE_WINDOW = fixKey("oneWindow");
const K_ROUND_NUMBER = fixKey("roundNumber");
const K_DRAW_PILE_COUNT = fixKey("drawPileCount");
const K_DRAW_PILE_BACK = fixKey("drawPileBack");
const K_ACTION_LOG = fixKey("actionLog");
const K_ACTION_LOG_APPEND = fixKey("actionLogAppend");
const K_ACTION_LOG_REPLACE = fixKey("actionLogReplace");
const K_PRES_EVENTS = fixKey("presentationEvents");
const K_PRES_APPEND = fixKey("presentationEventsAppend");
const K_PRES_REPLACE = fixKey("presentationEventsReplace");
const K_ROUND_WINNER_ID = fixKey("roundWinnerId");
const K_GAME_WINNER_ID = fixKey("gameWinnerId");
const K_LAST_STAND = fixKey("lastStandPlacements");
const K_ROUND_SCORE = fixKey("roundScore");
const K_TYPE = fixKey("type");
const K_MESSAGE = fixKey("message");
const K_AT = fixKey("at");
const K_KIND = fixKey("kind");
const K_CHAIN_ID = fixKey("chainId");
const K_ACTOR_ID = fixKey("actorId");
const K_TARGET_IDS = fixKey("targetIds");
const K_CARD_VALUE = fixKey("cardValue");
const K_CHAOS_KIND = fixKey("chaosKind");
const K_AMOUNT = fixKey("amount");
const K_LEVEL = fixKey("level");
const K_STARTS_AT = fixKey("startsAt");
const K_RESOLVES_AT = fixKey("resolvesAt");
const K_REMOVE = fixKey("remove");
const K_ADD = fixKey("add");
const K_PLAYER_ID = fixKey("playerId");
const K_EMOTE_ID = fixKey("emoteId");

// Pre-encoded frequent enum string values.
const SHORT_ATOMS = new Map<string, Uint8Array>();
for (const atom of [
  "red", "yellow", "green", "blue", "orange", "cyan", "purple", "pink",
  "light", "dark", "player", "waiting", "spectator",
  "lobby", "dealing", "playing", "roundEnd", "gameEnd",
  "skip", "reverse", "draw1", "draw2", "draw5", "flip",
  "wild", "wild2", "wild3", "wild4", "wildColor",
  "flashbang", "throwup", "steal", "favor", "peek", "timeskip", "nuke",
  "room", "play", "batch", "deal", "draw", "challenge", "one", "round", "error",
  "cardPlayed", "penalty", "stack", "catch", "shuffle", "chaos", "chaosBust",
  "handSwap", "handRotate", "deflect", "pause", "resume"
]) {
  SHORT_ATOMS.set(atom, fixKey(atom));
}

// Reusable growable MsgPack binary writer (zero reflection, zero per-field object allocation).
class MpWriter {
  buf: Uint8Array;
  dv: DataView;
  pos = 0;

  constructor(initialCapacity = 65_536) {
    this.buf = new Uint8Array(initialCapacity);
    this.dv = new DataView(this.buf.buffer, this.buf.byteOffset, this.buf.byteLength);
  }

  reset(): void {
    this.pos = 0;
  }

  ensure(extra: number): void {
    const needed = this.pos + extra;
    if (needed <= this.buf.byteLength) return;
    let nextCap = this.buf.byteLength * 2;
    while (nextCap < needed) nextCap *= 2;
    const next = new Uint8Array(nextCap);
    next.set(this.buf.subarray(0, this.pos), 0);
    this.buf = next;
    this.dv = new DataView(next.buffer, next.byteOffset, next.byteLength);
  }

  raw(bytes: Uint8Array): void {
    const len = bytes.byteLength;
    this.ensure(len);
    this.buf.set(bytes, this.pos);
    this.pos += len;
  }

  byte(b: number): void {
    this.ensure(1);
    this.buf[this.pos++] = b;
  }

  bool(v: boolean): void {
    this.ensure(1);
    this.buf[this.pos++] = v ? 0xc3 : 0xc2;
  }

  nil(): void {
    this.ensure(1);
    this.buf[this.pos++] = 0xc0;
  }

  mapHeader(count: number): void {
    if (count <= 15) {
      this.ensure(1);
      this.buf[this.pos++] = 0x80 | count;
    } else {
      this.ensure(3);
      const b = this.buf;
      let p = this.pos;
      b[p++] = 0xde;
      b[p++] = (count >>> 8) & 0xff;
      b[p++] = count & 0xff;
      this.pos = p;
    }
  }

  arrayHeader(count: number): void {
    if (count <= 15) {
      this.ensure(1);
      this.buf[this.pos++] = 0x90 | count;
    } else if (count <= 0xffff) {
      this.ensure(3);
      const b = this.buf;
      let p = this.pos;
      b[p++] = 0xdc;
      b[p++] = (count >>> 8) & 0xff;
      b[p++] = count & 0xff;
      this.pos = p;
    } else {
      this.ensure(5);
      const b = this.buf;
      let p = this.pos;
      b[p++] = 0xdd;
      b[p++] = (count >>> 24) & 0xff;
      b[p++] = (count >>> 16) & 0xff;
      b[p++] = (count >>> 8) & 0xff;
      b[p++] = count & 0xff;
      this.pos = p;
    }
  }

  num(n: number): void {
    // Fast integer path covers 0..2^32-1 and -2^31..-1; timestamps & floats use IEEE-754 float64.
    if (n >= 0 && n <= 0xffffffff && (n | 0) === n || (n >= 0 && n <= 0xffffffff && Math.floor(n) === n)) {
      if (n <= 127) {
        this.ensure(1);
        this.buf[this.pos++] = n;
        return;
      }
      if (n <= 0xff) {
        this.ensure(2);
        this.buf[this.pos++] = 0xcc;
        this.buf[this.pos++] = n;
        return;
      }
      if (n <= 0xffff) {
        this.ensure(3);
        this.buf[this.pos++] = 0xcd;
        this.buf[this.pos++] = (n >>> 8) & 0xff;
        this.buf[this.pos++] = n & 0xff;
        return;
      }
      this.ensure(5);
      this.buf[this.pos++] = 0xce;
      this.buf[this.pos++] = (n >>> 24) & 0xff;
      this.buf[this.pos++] = (n >>> 16) & 0xff;
      this.buf[this.pos++] = (n >>> 8) & 0xff;
      this.buf[this.pos++] = n & 0xff;
      return;
    }
    if (n < 0 && n >= -0x80000000 && (n | 0) === n) {
      if (n >= -32) {
        this.ensure(1);
        this.buf[this.pos++] = n & 0xff;
        return;
      }
      if (n >= -128) {
        this.ensure(2);
        this.buf[this.pos++] = 0xd0;
        this.buf[this.pos++] = n & 0xff;
        return;
      }
      if (n >= -32768) {
        this.ensure(3);
        this.buf[this.pos++] = 0xd1;
        this.buf[this.pos++] = (n >>> 8) & 0xff;
        this.buf[this.pos++] = n & 0xff;
        return;
      }
      this.ensure(5);
      this.buf[this.pos++] = 0xd2;
      this.dv.setInt32(this.pos, n, false);
      this.pos += 4;
      return;
    }
    this.ensure(9);
    this.buf[this.pos++] = 0xcb;
    this.dv.setFloat64(this.pos, n, false);
    this.pos += 8;
  }

  atom(s: string): void {
    const cached = SHORT_ATOMS.get(s);
    if (cached) {
      this.raw(cached);
      return;
    }
    this.str(s);
  }

  str(s: string): void {
    const len = s.length;
    // Fast ASCII copy (99.9% of IDs, logs, nicknames); fall back cleanly to UTF-8 on non-ASCII.
    this.ensure(3 + len);
    const start = this.pos;
    if (len <= 31) {
      const b = this.buf;
      b[start] = 0xa0 | len;
      let p = start + 1;
      for (let i = 0; i < len; i += 1) {
        const ch = s.charCodeAt(i);
        if (ch >= 128) {
          this.pos = start;
          this.writeUtf8(s);
          return;
        }
        b[p++] = ch;
      }
      this.pos = p;
      return;
    }
    if (len <= 255) {
      const b = this.buf;
      b[start] = 0xd9;
      b[start + 1] = len;
      let p = start + 2;
      for (let i = 0; i < len; i += 1) {
        const ch = s.charCodeAt(i);
        if (ch >= 128) {
          this.pos = start;
          this.writeUtf8(s);
          return;
        }
        b[p++] = ch;
      }
      this.pos = p;
      return;
    }
    this.writeUtf8(s);
  }

  private writeUtf8(s: string): void {
    const encoded = utf8Encoder.encode(s);
    const len = encoded.byteLength;
    if (len <= 31) {
      this.ensure(1 + len);
      this.buf[this.pos++] = 0xa0 | len;
    } else if (len <= 255) {
      this.ensure(2 + len);
      this.buf[this.pos++] = 0xd9;
      this.buf[this.pos++] = len;
    } else if (len <= 0xffff) {
      this.ensure(3 + len);
      this.buf[this.pos++] = 0xda;
      this.buf[this.pos++] = (len >>> 8) & 0xff;
      this.buf[this.pos++] = len & 0xff;
    } else {
      this.ensure(5 + len);
      this.buf[this.pos++] = 0xdb;
      this.buf[this.pos++] = (len >>> 24) & 0xff;
      this.buf[this.pos++] = (len >>> 16) & 0xff;
      this.buf[this.pos++] = (len >>> 8) & 0xff;
      this.buf[this.pos++] = len & 0xff;
    }
    this.buf.set(encoded, this.pos);
    this.pos += len;
  }

  any(value: unknown): void {
    this.raw(pack(value));
  }

  copySlice(): Uint8Array {
    const out = Buffer.allocUnsafe(this.pos);
    out.set(this.buf.subarray(0, this.pos), 0);
    return out;
  }
}

// Single-threaded scratch writers (never held across awaits).
const scratchA = new MpWriter(65_536);
const scratchB = new MpWriter(32_768);
const scratchCard = new MpWriter(256);
const settingsCache = new WeakMap<RoomSettings, Uint8Array>();
const cardBytesCache = new WeakMap<Card, Uint8Array>();
const oppFaceBytesCache = new WeakMap<OpponentCardFace, Uint8Array>();

function packedSettings(settings: RoomSettings): Uint8Array {
  let cached = settingsCache.get(settings);
  if (!cached) {
    cached = pack(settings);
    settingsCache.set(settings, cached);
  }
  return cached;
}

function writeCard(w: MpWriter, card: Card): void {
  let cached = cardBytesCache.get(card);
  if (!cached) {
    const cw = scratchCard;
    cw.reset();
    const hasSide = card.side !== undefined;
    cw.byte(hasSide ? 0x85 : 0x84);
    cw.raw(K_ID); cw.str(card.id);
    cw.raw(K_COLOR); card.color === null ? cw.nil() : cw.atom(card.color);
    cw.raw(K_VALUE); typeof card.value === "number" ? cw.num(card.value) : cw.atom(card.value);
    cw.raw(K_DECK_INDEX); cw.num(card.deckIndex);
    if (hasSide) {
      cw.raw(K_SIDE); cw.atom(card.side!);
    }
    cached = cw.copySlice();
    cardBytesCache.set(card, cached);
  }
  w.raw(cached);
}

function writeOpponentFace(w: MpWriter, face: OpponentCardFace): void {
  let cached = oppFaceBytesCache.get(face);
  if (!cached) {
    const cw = scratchCard;
    cw.reset();
    const hasSide = face.side !== undefined;
    cw.byte(hasSide ? 0x84 : 0x83);
    cw.raw(K_TRACKING_ID); cw.str(face.trackingId);
    cw.raw(K_COLOR); face.color === null ? cw.nil() : cw.atom(face.color);
    cw.raw(K_VALUE); typeof face.value === "number" ? cw.num(face.value) : cw.atom(face.value);
    if (hasSide) {
      cw.raw(K_SIDE); cw.atom(face.side!);
    }
    cached = cw.copySlice();
    oppFaceBytesCache.set(face, cached);
  }
  w.raw(cached);
}

function writeOpponentHand(w: MpWriter, hand: readonly OpponentCardFace[]): void {
  w.arrayHeader(hand.length);
  for (let i = 0; i < hand.length; i += 1) writeOpponentFace(w, hand[i]!);
}

function writePublicPlayer(w: MpWriter, p: PublicPlayer, includeOpposite: boolean): void {
  let count = 14;
  if (p.finishedRank !== undefined) count += 1;
  if (p.chaosBusted !== undefined) count += 1;
  if (p.team !== undefined) count += 1;
  if (p.isBot !== undefined) count += 1;
  const opp = includeOpposite ? p.oppositeHand : undefined;
  if (opp !== undefined) count += 1;
  w.mapHeader(count);
  w.raw(K_ID); w.str(p.id);
  w.raw(K_NICKNAME); w.str(p.nickname);
  w.raw(K_AVATAR_ID); w.str(p.avatarId);
  w.raw(K_SEAT); w.num(p.seat);
  w.raw(K_CARD_COUNT); w.num(p.cardCount);
  w.raw(K_SCORE); w.num(p.score);
  w.raw(K_CONNECTED); w.bool(p.connected);
  w.raw(K_AWAY); w.bool(p.away);
  w.raw(K_IS_HOST); w.bool(p.isHost);
  w.raw(K_READY); w.bool(p.ready);
  w.raw(K_CALLED_ONE); w.bool(p.calledOne);
  w.raw(K_AUTO_PLAY); w.bool(p.autoPlay);
  w.raw(K_MISSED); w.num(p.missedDisconnectedTurns);
  w.raw(K_PING); w.num(p.ping);
  if (p.finishedRank !== undefined) { w.raw(K_FINISHED_RANK); w.num(p.finishedRank); }
  if (p.chaosBusted !== undefined) { w.raw(K_CHAOS_BUSTED); w.bool(p.chaosBusted); }
  if (p.team !== undefined) { w.raw(K_TEAM); w.num(p.team); }
  if (p.isBot !== undefined) { w.raw(K_IS_BOT); w.bool(p.isBot); }
  if (opp !== undefined) { w.raw(K_OPPOSITE_HAND); writeOpponentHand(w, opp); }
}

function writeSelfState(w: MpWriter, self: PrivatePlayerState): void {
  let count = 3;
  if (self.drawnCardId !== undefined) count += 1;
  if (self.resumeToken !== undefined) count += 1;
  w.byte(0x80 | count);
  w.raw(K_ID); w.str(self.id);
  w.raw(K_ROLE); w.atom(self.role);
  w.raw(K_HAND);
  w.arrayHeader(self.hand.length);
  for (let i = 0; i < self.hand.length; i += 1) writeCard(w, self.hand[i]!);
  if (self.drawnCardId !== undefined) { w.raw(K_DRAWN_CARD_ID); w.str(self.drawnCardId); }
  if (self.resumeToken !== undefined) { w.raw(K_RESUME_TOKEN); w.str(self.resumeToken); }
}

function writeViewer(w: MpWriter, v: PublicViewer): void {
  w.byte(0x85);
  w.raw(K_ID); w.str(v.id);
  w.raw(K_NICKNAME); w.str(v.nickname);
  w.raw(K_AVATAR_ID); w.str(v.avatarId);
  w.raw(K_CONNECTED); w.bool(v.connected);
  w.raw(K_ROLE); w.atom(v.role);
}

function writeLogEntry(w: MpWriter, e: GameLogEntry): void {
  w.byte(0x84);
  w.raw(K_SEQ); w.num(e.seq);
  w.raw(K_TYPE); w.atom(e.type);
  w.raw(K_MESSAGE); w.str(e.message);
  w.raw(K_AT); w.num(e.at);
}

function writePresentationEvent(w: MpWriter, e: PresentationEvent): void {
  let count = 5;
  if (e.chainId !== undefined) count += 1;
  if (e.actorId !== undefined) count += 1;
  if (e.targetIds !== undefined) count += 1;
  if (e.cardValue !== undefined) count += 1;
  if (e.chaosKind !== undefined) count += 1;
  if (e.phase !== undefined) count += 1;
  if (e.color !== undefined) count += 1;
  if (e.amount !== undefined) count += 1;
  if (e.level !== undefined) count += 1;
  w.mapHeader(count);
  w.raw(K_ID); w.num(e.id);
  w.raw(K_SEQ); w.num(e.seq);
  w.raw(K_KIND); w.atom(e.kind);
  w.raw(K_STARTS_AT); w.num(e.startsAt);
  w.raw(K_RESOLVES_AT); w.num(e.resolvesAt);
  if (e.chainId !== undefined) { w.raw(K_CHAIN_ID); w.num(e.chainId); }
  if (e.actorId !== undefined) { w.raw(K_ACTOR_ID); w.str(e.actorId); }
  if (e.targetIds !== undefined) {
    w.raw(K_TARGET_IDS);
    w.arrayHeader(e.targetIds.length);
    for (let i = 0; i < e.targetIds.length; i += 1) w.str(e.targetIds[i]!);
  }
  if (e.cardValue !== undefined) {
    w.raw(K_CARD_VALUE);
    typeof e.cardValue === "number" ? w.num(e.cardValue) : w.atom(e.cardValue);
  }
  if (e.chaosKind !== undefined) { w.raw(K_CHAOS_KIND); w.atom(e.chaosKind); }
  if (e.phase !== undefined) { w.raw(K_PHASE); w.atom(e.phase); }
  if (e.color !== undefined) { w.raw(K_COLOR); w.atom(e.color); }
  if (e.amount !== undefined) { w.raw(K_AMOUNT); w.num(e.amount); }
  if (e.level !== undefined) { w.raw(K_LEVEL); w.num(e.level); }
}

function writeOppositeHandPatch(w: MpWriter, patch: OppositeHandPatch): void {
  const hasRem = patch.remove !== undefined;
  const hasAdd = patch.add !== undefined;
  w.byte(0x80 | ((hasRem ? 1 : 0) + (hasAdd ? 1 : 0)));
  if (hasRem) {
    w.raw(K_REMOVE);
    w.arrayHeader(patch.remove!.length);
    for (let i = 0; i < patch.remove!.length; i += 1) w.str(patch.remove![i]!);
  }
  if (hasAdd) {
    w.raw(K_ADD);
    writeOpponentHand(w, patch.add!);
  }
}

function writeSelfHandPatch(w: MpWriter, patch: SelfHandPatch): void {
  let count = 0;
  if (patch.remove !== undefined) count += 1;
  if (patch.add !== undefined) count += 1;
  if (patch.drawnCardId !== undefined) count += 1;
  w.byte(0x80 | count);
  if (patch.remove !== undefined) {
    w.raw(K_REMOVE);
    w.arrayHeader(patch.remove.length);
    for (let i = 0; i < patch.remove.length; i += 1) w.str(patch.remove[i]!);
  }
  if (patch.add !== undefined) {
    w.raw(K_ADD);
    w.arrayHeader(patch.add.length);
    for (let i = 0; i < patch.add.length; i += 1) writeCard(w, patch.add[i]!);
  }
  if (patch.drawnCardId !== undefined) {
    w.raw(K_DRAWN_CARD_ID);
    patch.drawnCardId === null ? w.nil() : w.str(patch.drawnCardId);
  }
}

function writePlayerDelta(w: MpWriter, p: PlayerDelta): void {
  // Fast path for ping-only patches (the single most frequent playerPatch).
  let count = 1;
  if (p.ping !== undefined) count += 1;
  if (p.cardCount !== undefined) count += 1;
  if (p.nickname !== undefined) count += 1;
  if (p.avatarId !== undefined) count += 1;
  if (p.seat !== undefined) count += 1;
  if (p.score !== undefined) count += 1;
  if (p.connected !== undefined) count += 1;
  if (p.away !== undefined) count += 1;
  if (p.isHost !== undefined) count += 1;
  if (p.ready !== undefined) count += 1;
  if (p.calledOne !== undefined) count += 1;
  if (p.autoPlay !== undefined) count += 1;
  if (p.missedDisconnectedTurns !== undefined) count += 1;
  if (p.finishedRank !== undefined) count += 1;
  if (p.chaosBusted !== undefined) count += 1;
  if (p.team !== undefined) count += 1;
  if (p.oppositeHand !== undefined) count += 1;
  if (p.oppositeHandPatch !== undefined) count += 1;

  w.mapHeader(count);
  w.raw(K_ID); w.str(p.id);
  if (p.ping !== undefined) { w.raw(K_PING); w.num(p.ping); }
  if (count === 2 && p.ping !== undefined) return;
  if (p.cardCount !== undefined) { w.raw(K_CARD_COUNT); w.num(p.cardCount); }
  if (p.nickname !== undefined) { w.raw(K_NICKNAME); w.str(p.nickname); }
  if (p.avatarId !== undefined) { w.raw(K_AVATAR_ID); w.str(p.avatarId); }
  if (p.seat !== undefined) { w.raw(K_SEAT); w.num(p.seat); }
  if (p.score !== undefined) { w.raw(K_SCORE); w.num(p.score); }
  if (p.connected !== undefined) { w.raw(K_CONNECTED); w.bool(p.connected); }
  if (p.away !== undefined) { w.raw(K_AWAY); w.bool(p.away); }
  if (p.isHost !== undefined) { w.raw(K_IS_HOST); w.bool(p.isHost); }
  if (p.ready !== undefined) { w.raw(K_READY); w.bool(p.ready); }
  if (p.calledOne !== undefined) { w.raw(K_CALLED_ONE); w.bool(p.calledOne); }
  if (p.autoPlay !== undefined) { w.raw(K_AUTO_PLAY); w.bool(p.autoPlay); }
  if (p.missedDisconnectedTurns !== undefined) { w.raw(K_MISSED); w.num(p.missedDisconnectedTurns); }
  if (p.finishedRank !== undefined) { w.raw(K_FINISHED_RANK); p.finishedRank === null ? w.nil() : w.num(p.finishedRank); }
  if (p.chaosBusted !== undefined) { w.raw(K_CHAOS_BUSTED); p.chaosBusted === null ? w.nil() : w.bool(p.chaosBusted); }
  if (p.team !== undefined) { w.raw(K_TEAM); p.team === null ? w.nil() : w.num(p.team); }
  if (p.oppositeHand !== undefined) {
    w.raw(K_OPPOSITE_HAND);
    p.oppositeHand === null ? w.nil() : writeOpponentHand(w, p.oppositeHand);
  }
  if (p.oppositeHandPatch !== undefined) {
    w.raw(K_OPPOSITE_HAND_PATCH);
    writeOppositeHandPatch(w, p.oppositeHandPatch);
  }
}

/**
 * Direct zero-reflection MsgPack encoder for `state.delta` Colyseus ROOM_DATA frames.
 */
export function encodeStateDelta(delta: GameSnapshotDelta): Uint8Array {
  if (!DELTA_PREFIX) {
    return getMessageBytes.raw(Protocol.ROOM_DATA, "state.delta", delta);
  }
  const w = scratchB;
  w.reset();
  w.raw(DELTA_PREFIX);
  // Reserve 3 bytes for map16 header (0xde, hi, lo) and backfill exact entry count.
  const mapHeaderPos = w.pos;
  w.ensure(3);
  w.pos += 3;
  let count = 4;

  w.raw(K_BASE_FRAME_ID); w.num(delta.baseFrameId);
  w.raw(K_FRAME_ID); w.num(delta.frameId);
  w.raw(K_SEQ); w.num(delta.seq);
  w.raw(K_SERVER_NOW); w.num(delta.serverNow);

  if (delta.phase !== undefined) { count += 1; w.raw(K_PHASE); w.atom(delta.phase); }
  if (delta.settings !== undefined) { count += 1; w.raw(K_SETTINGS); w.raw(packedSettings(delta.settings)); }
  if (delta.players !== undefined) {
    count += 1;
    w.raw(K_PLAYERS);
    w.arrayHeader(delta.players.length);
    for (let i = 0; i < delta.players.length; i += 1) writePublicPlayer(w, delta.players[i]!, true);
  }
  if (delta.playerPatches !== undefined) {
    count += 1;
    w.raw(K_PLAYER_PATCHES);
    w.arrayHeader(delta.playerPatches.length);
    for (let i = 0; i < delta.playerPatches.length; i += 1) writePlayerDelta(w, delta.playerPatches[i]!);
  }
  if (delta.viewers !== undefined) {
    count += 1;
    w.raw(K_VIEWERS);
    w.arrayHeader(delta.viewers.length);
    for (let i = 0; i < delta.viewers.length; i += 1) writeViewer(w, delta.viewers[i]!);
  }
  if (delta.self !== undefined) {
    count += 1;
    w.raw(K_SELF);
    delta.self === null ? w.nil() : writeSelfState(w, delta.self);
  }
  if (delta.selfHandPatch !== undefined) {
    count += 1;
    w.raw(K_SELF_HAND_PATCH);
    writeSelfHandPatch(w, delta.selfHandPatch);
  }
  if (delta.discardTop !== undefined) {
    count += 1;
    w.raw(K_DISCARD_TOP);
    delta.discardTop === null ? w.nil() : writeCard(w, delta.discardTop);
  }
  if (delta.activeColor !== undefined) {
    count += 1;
    w.raw(K_ACTIVE_COLOR);
    delta.activeColor === null ? w.nil() : w.atom(delta.activeColor);
  }
  if (delta.direction !== undefined) { count += 1; w.raw(K_DIRECTION); w.num(delta.direction); }
  if (delta.currentPlayerId !== undefined) {
    count += 1;
    w.raw(K_CURRENT_PLAYER_ID);
    delta.currentPlayerId === null ? w.nil() : w.str(delta.currentPlayerId);
  }
  if (delta.turnDeadline !== undefined) {
    count += 1;
    w.raw(K_TURN_DEADLINE);
    delta.turnDeadline === null ? w.nil() : w.num(delta.turnDeadline);
  }
  if (delta.pendingChallenge !== undefined) {
    count += 1;
    w.raw(K_PENDING_CHALLENGE);
    delta.pendingChallenge === null ? w.nil() : w.any(delta.pendingChallenge);
  }
  if (delta.pendingStack !== undefined) {
    count += 1;
    w.raw(K_PENDING_STACK);
    delta.pendingStack === null ? w.nil() : w.any(delta.pendingStack);
  }
  if (delta.pendingBatchPlay !== undefined) {
    count += 1;
    w.raw(K_PENDING_BATCH_PLAY);
    delta.pendingBatchPlay === null ? w.nil() : w.any(delta.pendingBatchPlay);
  }
  if (delta.pendingChaos !== undefined) {
    count += 1;
    w.raw(K_PENDING_CHAOS);
    delta.pendingChaos === null ? w.nil() : w.any(delta.pendingChaos);
  }
  if (delta.pendingHandSwap !== undefined) {
    count += 1;
    w.raw(K_PENDING_HAND_SWAP);
    delta.pendingHandSwap === null ? w.nil() : w.any(delta.pendingHandSwap);
  }
  if (delta.pendingDraw !== undefined) {
    count += 1;
    w.raw(K_PENDING_DRAW);
    delta.pendingDraw === null ? w.nil() : w.any(delta.pendingDraw);
  }
  if (delta.flipSide !== undefined) {
    count += 1;
    w.raw(K_FLIP_SIDE);
    delta.flipSide === null ? w.nil() : w.atom(delta.flipSide);
  }
  if (delta.pendingFlip !== undefined) {
    count += 1;
    w.raw(K_PENDING_FLIP);
    delta.pendingFlip === null ? w.nil() : w.any(delta.pendingFlip);
  }
  if (delta.roundDeal !== undefined) {
    count += 1;
    w.raw(K_ROUND_DEAL);
    delta.roundDeal === null ? w.nil() : w.any(delta.roundDeal);
  }
  if (delta.pauseReason !== undefined) {
    count += 1;
    w.raw(K_PAUSE_REASON);
    delta.pauseReason === null ? w.nil() : w.str(delta.pauseReason);
  }
  if (delta.oneWindow !== undefined) {
    count += 1;
    w.raw(K_ONE_WINDOW);
    delta.oneWindow === null ? w.nil() : w.any(delta.oneWindow);
  }
  if (delta.roundNumber !== undefined) { count += 1; w.raw(K_ROUND_NUMBER); w.num(delta.roundNumber); }
  if (delta.drawPileCount !== undefined) { count += 1; w.raw(K_DRAW_PILE_COUNT); w.num(delta.drawPileCount); }
  if (delta.drawPileBack !== undefined) {
    count += 1;
    w.raw(K_DRAW_PILE_BACK);
    delta.drawPileBack === null ? w.nil() : writeOpponentFace(w, delta.drawPileBack);
  }
  if (delta.actionLogAppend !== undefined) {
    count += 1;
    w.raw(K_ACTION_LOG_APPEND);
    w.arrayHeader(delta.actionLogAppend.length);
    for (let i = 0; i < delta.actionLogAppend.length; i += 1) writeLogEntry(w, delta.actionLogAppend[i]!);
  }
  if (delta.actionLogReplace !== undefined) {
    count += 1;
    w.raw(K_ACTION_LOG_REPLACE);
    w.arrayHeader(delta.actionLogReplace.length);
    for (let i = 0; i < delta.actionLogReplace.length; i += 1) writeLogEntry(w, delta.actionLogReplace[i]!);
  }
  if (delta.presentationEventsAppend !== undefined) {
    count += 1;
    w.raw(K_PRES_APPEND);
    w.arrayHeader(delta.presentationEventsAppend.length);
    for (let i = 0; i < delta.presentationEventsAppend.length; i += 1) writePresentationEvent(w, delta.presentationEventsAppend[i]!);
  }
  if (delta.presentationEventsReplace !== undefined) {
    count += 1;
    w.raw(K_PRES_REPLACE);
    w.arrayHeader(delta.presentationEventsReplace.length);
    for (let i = 0; i < delta.presentationEventsReplace.length; i += 1) writePresentationEvent(w, delta.presentationEventsReplace[i]!);
  }
  if (delta.roundWinnerId !== undefined) {
    count += 1;
    w.raw(K_ROUND_WINNER_ID);
    delta.roundWinnerId === null ? w.nil() : w.str(delta.roundWinnerId);
  }
  if (delta.gameWinnerId !== undefined) {
    count += 1;
    w.raw(K_GAME_WINNER_ID);
    delta.gameWinnerId === null ? w.nil() : w.str(delta.gameWinnerId);
  }
  if (delta.lastStandPlacements !== undefined) {
    count += 1;
    w.raw(K_LAST_STAND);
    delta.lastStandPlacements === null ? w.nil() : w.any(delta.lastStandPlacements);
  }
  if (delta.roundScore !== undefined) {
    count += 1;
    w.raw(K_ROUND_SCORE);
    delta.roundScore === null ? w.nil() : w.any(delta.roundScore);
  }

  w.buf[mapHeaderPos] = 0xde;
  w.buf[mapHeaderPos + 1] = (count >>> 8) & 0xff;
  w.buf[mapHeaderPos + 2] = count & 0xff;
  return w.copySlice();
}

export function encodeEmoteMessage(emote: EmoteMessage): Uint8Array {
  if (!EMOTE_PREFIX) {
    return getMessageBytes.raw(Protocol.ROOM_DATA, "chat.emote", emote);
  }
  const w = scratchB;
  w.reset();
  w.raw(EMOTE_PREFIX);
  w.byte(0x82);
  w.raw(K_PLAYER_ID); w.str(emote.playerId);
  w.raw(K_EMOTE_ID); w.str(emote.emoteId);
  return w.copySlice();
}

function encodeCoreEntries(frame: BroadcastFrame): { count: number; body: Uint8Array } {
  const b = frame.sharedBase;
  const w = scratchA;
  w.reset();
  let count = 9;
  w.raw(K_SEQ); w.num(b.seq);
  if (b.frameId !== undefined) { count += 1; w.raw(K_FRAME_ID); w.num(b.frameId); }
  if (b.serverNow !== undefined) { count += 1; w.raw(K_SERVER_NOW); w.num(b.serverNow); }
  w.raw(K_CODE); w.str(b.code);
  w.raw(K_PHASE); w.atom(b.phase);
  w.raw(K_SETTINGS); w.raw(packedSettings(b.settings));
  w.raw(K_VIEWERS);
  w.arrayHeader(b.viewers.length);
  for (let i = 0; i < b.viewers.length; i += 1) writeViewer(w, b.viewers[i]!);
  w.raw(K_DIRECTION); w.num(b.direction);
  w.raw(K_ROUND_NUMBER); w.num(b.roundNumber);
  w.raw(K_DRAW_PILE_COUNT); w.num(b.drawPileCount);
  w.raw(K_ACTION_LOG);
  w.arrayHeader(b.actionLog.length);
  for (let i = 0; i < b.actionLog.length; i += 1) writeLogEntry(w, b.actionLog[i]!);

  // When there are no opposite hands, bake `players` directly into `coreBody`.
  if (!frame.hasOppositeHands) {
    count += 1;
    w.raw(K_PLAYERS);
    const players = frame.playersWithAllOpposite;
    w.arrayHeader(players.length);
    for (let i = 0; i < players.length; i += 1) writePublicPlayer(w, players[i]!, false);
  }

  if (b.discardTop !== undefined) { count += 1; w.raw(K_DISCARD_TOP); writeCard(w, b.discardTop); }
  if (b.activeColor !== undefined) { count += 1; w.raw(K_ACTIVE_COLOR); w.atom(b.activeColor); }
  if (b.currentPlayerId !== undefined) { count += 1; w.raw(K_CURRENT_PLAYER_ID); w.str(b.currentPlayerId); }
  if (b.turnDeadline !== undefined) { count += 1; w.raw(K_TURN_DEADLINE); w.num(b.turnDeadline); }
  if (b.pendingChallenge !== undefined) { count += 1; w.raw(K_PENDING_CHALLENGE); w.any(b.pendingChallenge); }
  if (b.pendingStack !== undefined) { count += 1; w.raw(K_PENDING_STACK); w.any(b.pendingStack); }
  if (b.pendingBatchPlay !== undefined) { count += 1; w.raw(K_PENDING_BATCH_PLAY); w.any(b.pendingBatchPlay); }
  if (b.pendingHandSwap !== undefined) { count += 1; w.raw(K_PENDING_HAND_SWAP); w.any(b.pendingHandSwap); }
  if (b.flipSide !== undefined) { count += 1; w.raw(K_FLIP_SIDE); w.atom(b.flipSide); }
  if (b.pendingFlip !== undefined) { count += 1; w.raw(K_PENDING_FLIP); w.any(b.pendingFlip); }
  if (b.roundDeal !== undefined) { count += 1; w.raw(K_ROUND_DEAL); w.any(b.roundDeal); }
  if (b.pauseReason !== undefined) { count += 1; w.raw(K_PAUSE_REASON); w.str(b.pauseReason); }
  if (b.oneWindow !== undefined) { count += 1; w.raw(K_ONE_WINDOW); w.any(b.oneWindow); }
  if (b.drawPileBack !== undefined) { count += 1; w.raw(K_DRAW_PILE_BACK); writeOpponentFace(w, b.drawPileBack); }
  if (b.presentationEvents !== undefined) {
    count += 1;
    w.raw(K_PRES_EVENTS);
    w.arrayHeader(b.presentationEvents.length);
    for (let i = 0; i < b.presentationEvents.length; i += 1) writePresentationEvent(w, b.presentationEvents[i]!);
  }
  if (b.roundWinnerId !== undefined) { count += 1; w.raw(K_ROUND_WINNER_ID); w.str(b.roundWinnerId); }
  if (b.gameWinnerId !== undefined) { count += 1; w.raw(K_GAME_WINNER_ID); w.str(b.gameWinnerId); }
  if (b.lastStandPlacements !== undefined) { count += 1; w.raw(K_LAST_STAND); w.any(b.lastStandPlacements); }
  if (b.roundScore !== undefined) { count += 1; w.raw(K_ROUND_SCORE); w.any(b.roundScore); }

  return { count, body: w.copySlice() };
}

/**
 * Direct binary MsgPack full-snapshot encoder. Serializes shared public entries
 * and per-player opposite-hand entries ONCE per BroadcastFrame with zero reflection,
 * then stitches each socket's personalized frame directly into one buffer.
 */
export function createFullSnapshotEncoder(frame: BroadcastFrame): FullSnapshotEncoder {
  let initialized = false;
  const fallbackOnly = STATE_PREFIX === null;

  let coreCount = 0;
  let coreBody: Uint8Array | null = null;
  let sharedChaosBytes: Uint8Array | null = null;
  let sharedDrawBytes: Uint8Array | null = null;

  let playersKeyAndArrHeader: Uint8Array | null = null;
  let allOppItemsBuf: Uint8Array | null = null;
  let oppOffsets: Int32Array | null = null;
  let basePlayerBuf: Uint8Array | null = null;
  let baseOffsets: Int32Array | null = null;
  // Pre-concatenated shared public frame for spectators/viewers (one memcpy per spectator!).
  let spectatorBody: Uint8Array | null = null;
  let spectatorEntryCount = 0;
  let anonCache: Uint8Array | null = null;

  const init = (): void => {
    if (initialized) return;
    initialized = true;
    if (fallbackOnly) return;

    const core = encodeCoreEntries(frame);
    coreCount = core.count;
    coreBody = core.body;

    if (frame.sharedPendingChaosBase) {
      const w = scratchA;
      w.reset();
      w.raw(K_PENDING_CHAOS);
      w.any(frame.sharedPendingChaosBase);
      sharedChaosBytes = w.copySlice();
    }

    if (frame.sharedPendingDrawOther) {
      const w = scratchA;
      w.reset();
      w.raw(K_PENDING_DRAW);
      w.any(frame.sharedPendingDrawOther);
      sharedDrawBytes = w.copySlice();
    }

    if (frame.hasOppositeHands) {
      const oppPlayers = frame.playersWithAllOpposite;
      const basePlayers = frame.basePlayers;
      const count = oppPlayers.length;

      const hw = scratchB;
      hw.reset();
      hw.raw(K_PLAYERS);
      hw.arrayHeader(count);
      playersKeyAndArrHeader = hw.copySlice();

      const w = scratchA;
      w.reset();
      const oOff = new Int32Array(count + 1);
      for (let i = 0; i < count; i += 1) {
        oOff[i] = w.pos;
        writePublicPlayer(w, oppPlayers[i]!, true);
      }
      oOff[count] = w.pos;
      allOppItemsBuf = w.copySlice();
      oppOffsets = oOff;

      w.reset();
      const bOff = new Int32Array(count + 1);
      for (let i = 0; i < count; i += 1) {
        bOff[i] = w.pos;
        writePublicPlayer(w, basePlayers[i]!, false);
      }
      bOff[count] = w.pos;
      basePlayerBuf = w.copySlice();
      baseOffsets = bOff;
    }

    // Pre-assemble the shared body (core + all-opposite players + shared chaos/draw) ONCE.
    if (coreBody) {
      let specLen = coreBody.byteLength;
      let specCount = coreCount;
      if (frame.hasOppositeHands && playersKeyAndArrHeader && allOppItemsBuf) {
        specLen += playersKeyAndArrHeader.byteLength + allOppItemsBuf.byteLength;
        specCount += 1;
      }
      if (sharedChaosBytes) {
        specLen += sharedChaosBytes.byteLength;
        specCount += 1;
      }
      if (sharedDrawBytes) {
        specLen += sharedDrawBytes.byteLength;
        specCount += 1;
      }
      const sb = Buffer.allocUnsafe(specLen);
      let pos = 0;
      sb.set(coreBody, pos); pos += coreBody.byteLength;
      if (frame.hasOppositeHands && playersKeyAndArrHeader && allOppItemsBuf) {
        sb.set(playersKeyAndArrHeader, pos); pos += playersKeyAndArrHeader.byteLength;
        sb.set(allOppItemsBuf, pos); pos += allOppItemsBuf.byteLength;
      }
      if (sharedChaosBytes) { sb.set(sharedChaosBytes, pos); pos += sharedChaosBytes.byteLength; }
      if (sharedDrawBytes) { sb.set(sharedDrawBytes, pos); }
      spectatorBody = sb;
      spectatorEntryCount = specCount;
    }
  };

  const fallbackEncode = (playerId?: string): Uint8Array =>
    getMessageBytes.raw(Protocol.ROOM_DATA, "state", buildFullSnapshotFromFrame(frame, playerId));

  return {
    encodeFor(playerId?: string): Uint8Array {
      init();
      if (fallbackOnly || !STATE_PREFIX || !coreBody || !spectatorBody) {
        return fallbackEncode(playerId);
      }

      const selfIdx = playerId ? frame.playerIndexById.get(playerId) : undefined;
      const selfState = playerId ? frame.buildSelfState(playerId) : undefined;
      const needsCustomChaos = Boolean(
        frame.sharedPendingChaosBase &&
        playerId &&
        playerId === frame.pendingChaosChooserId &&
        frame.pendingChaosTargetId &&
        frame.playerById.has(frame.pendingChaosTargetId)
      );
      const needsCustomDraw = Boolean(
        frame.sharedPendingDrawOther &&
        playerId &&
        playerId === frame.pendingDrawPlayerId &&
        frame.pendingDrawSelf
      );

      // Fast path 1: spectator / waiting viewer / anonymous (single allocation, 1 memcpy of shared public body!).
      if (selfIdx === undefined && !needsCustomChaos && !needsCustomDraw) {
        if (!selfState) {
          if (anonCache) return anonCache;
          const out = Buffer.allocUnsafe(STATE_PREFIX.byteLength + 3 + spectatorBody.byteLength);
          out.set(STATE_PREFIX, 0);
          let p = STATE_PREFIX.byteLength;
          out[p++] = 0xde;
          out[p++] = (spectatorEntryCount >>> 8) & 0xff;
          out[p++] = spectatorEntryCount & 0xff;
          out.set(spectatorBody, p);
          anonCache = out;
          return out;
        }
        const tw = scratchB;
        tw.reset();
        tw.raw(K_SELF);
        writeSelfState(tw, selfState);
        const totalEntries = spectatorEntryCount + 1;
        const out = Buffer.allocUnsafe(STATE_PREFIX.byteLength + 3 + spectatorBody.byteLength + tw.pos);
        out.set(STATE_PREFIX, 0);
        let p = STATE_PREFIX.byteLength;
        out[p++] = 0xde;
        out[p++] = (totalEntries >>> 8) & 0xff;
        out[p++] = totalEntries & 0xff;
        out.set(spectatorBody, p); p += spectatorBody.byteLength;
        out.set(tw.buf.subarray(0, tw.pos), p);
        return out;
      }

      // Fast path 2: seated player (encode only personalized tail into scratchB, then allocate ONE exact buffer).
      const tw = scratchB;
      tw.reset();
      let tailEntries = 0;
      if (selfState) {
        tailEntries += 1;
        tw.raw(K_SELF);
        writeSelfState(tw, selfState);
      }
      if (frame.sharedPendingChaosBase) {
        tailEntries += 1;
        if (needsCustomChaos) {
          const target = frame.playerById.get(frame.pendingChaosTargetId!)!;
          tw.raw(K_PENDING_CHAOS);
          tw.any({
            ...frame.sharedPendingChaosBase,
            selectableCards: target.hand.map(chaosSelectableCard)
          });
        } else if (sharedChaosBytes) {
          tw.raw(sharedChaosBytes);
        }
      }
      if (frame.sharedPendingDrawOther) {
        tailEntries += 1;
        if (needsCustomDraw) {
          tw.raw(K_PENDING_DRAW);
          tw.any(frame.pendingDrawSelf);
        } else if (sharedDrawBytes) {
          tw.raw(sharedDrawBytes);
        }
      }

      let totalEntries = coreCount + tailEntries;
      let totalBytes = STATE_PREFIX.byteLength + 3 + coreBody.byteLength + tw.pos;
      let oppStart = 0;
      let oppEnd = 0;
      let baseSlice: Uint8Array | null = null;
      const hasOppSplice = Boolean(
        frame.hasOppositeHands && playersKeyAndArrHeader && allOppItemsBuf && oppOffsets && basePlayerBuf && baseOffsets
      );
      if (hasOppSplice) {
        totalEntries += 1;
        if (selfIdx !== undefined) {
          oppStart = oppOffsets![selfIdx]!;
          oppEnd = oppOffsets![selfIdx + 1]!;
          baseSlice = basePlayerBuf!.subarray(baseOffsets![selfIdx]!, baseOffsets![selfIdx + 1]!);
          totalBytes +=
            playersKeyAndArrHeader!.byteLength +
            oppStart +
            baseSlice.byteLength +
            (allOppItemsBuf!.byteLength - oppEnd);
        } else {
          totalBytes += playersKeyAndArrHeader!.byteLength + allOppItemsBuf!.byteLength;
        }
      }

      const out = Buffer.allocUnsafe(totalBytes);
      out.set(STATE_PREFIX, 0);
      let p = STATE_PREFIX.byteLength;
      out[p++] = 0xde;
      out[p++] = (totalEntries >>> 8) & 0xff;
      out[p++] = totalEntries & 0xff;
      out.set(coreBody, p); p += coreBody.byteLength;

      if (hasOppSplice) {
        out.set(playersKeyAndArrHeader!, p); p += playersKeyAndArrHeader!.byteLength;
        if (selfIdx !== undefined && baseSlice) {
          if (oppStart > 0) {
            out.set(allOppItemsBuf!.subarray(0, oppStart), p); p += oppStart;
          }
          out.set(baseSlice, p); p += baseSlice.byteLength;
          if (oppEnd < allOppItemsBuf!.byteLength) {
            out.set(allOppItemsBuf!.subarray(oppEnd), p); p += allOppItemsBuf!.byteLength - oppEnd;
          }
        } else {
          out.set(allOppItemsBuf!, p); p += allOppItemsBuf!.byteLength;
        }
      }

      if (tw.pos > 0) {
        out.set(tw.buf.subarray(0, tw.pos), p);
      }
      return out;
    }
  };
}
