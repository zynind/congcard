"use client";

import { create } from "zustand";
import { applySnapshotDelta, EMOTE_IDS, type ChatMessage, type EmoteId, type EmoteMessage, type GameSnapshot, type GameSnapshotDelta, type PlayerDelta } from "@congcard/shared/protocol";
import { diffSnapshots, eventActionLockMs, isVisibleUiEvent, type UiEvent } from "./events";
import { playUiEventSounds, stopNukeCountdownAudio } from "./sound";

export interface RoomError {
  id: number;
  message: string;
  code?: string;
}

export interface ActiveReaction {
  id: number;
  emoteId: EmoteId;
}

interface RoomStore {
  snapshot: GameSnapshot | null;
  /** Referentially stable across ping-only deltas so board/hand/table skip re-rendering on ping ticks. */
  boardSnapshot: GameSnapshot | null;
  /** Tracks the exact snapshot produced by the last ping-only delta so direct test setState({ snapshot }) stays live. */
  pingOnlySnapshot: GameSnapshot | null;
  /** Per-player live ping map subscribed exclusively by PingBadge leaves. */
  pings: Record<string, number>;
  /** Local client round-trip latency in ms for the header badge (also covers viewers). */
  selfPing: number;
  events: UiEvent[];
  /** Latest reaction per player id; entries remove themselves after REACTION_VISIBLE_MS. */
  reactions: Record<string, ActiveReaction>;
  /** What was said after rounds in this room, oldest first. */
  chat: ChatMessage[];
  error: RoomError | null;
  /** serverNow - Date.now(); add to local time to get server time. */
  clockOffset: number;
  eventLockUntil: number;
  setSnapshot: (snapshot: GameSnapshot | null) => void;
  applyDelta: (delta: GameSnapshotDelta) => boolean;
  dismissEvent: (id: number) => void;
  showReaction: (message: EmoteMessage) => void;
  addChat: (message: ChatMessage) => void;
  /** Feeds a measured round trip into the server clock. */
  noteRoundTrip: (ms: number) => void;
  setError: (message: string, code?: string) => void;
  reset: () => void;
}

/**
 * Selects the gameplay snapshot without waking React trees on ping-only deltas.
 * Falls back transparently to `state.snapshot` whenever tests call `useRoomStore.setState({ snapshot })` directly.
 */
export function selectBoardSnapshot(state: RoomStore): GameSnapshot | null {
  return state.snapshot === state.pingOnlySnapshot ? state.boardSnapshot : state.snapshot;
}

function isPingOnlyPlayerPatch(patch: PlayerDelta): boolean {
  return (
    patch.ping !== undefined &&
    patch.nickname === undefined &&
    patch.avatarId === undefined &&
    patch.seat === undefined &&
    patch.cardCount === undefined &&
    patch.score === undefined &&
    patch.connected === undefined &&
    patch.away === undefined &&
    patch.isHost === undefined &&
    patch.ready === undefined &&
    patch.calledOne === undefined &&
    patch.autoPlay === undefined &&
    patch.missedDisconnectedTurns === undefined &&
    patch.finishedRank === undefined &&
    patch.chaosBusted === undefined &&
    patch.team === undefined &&
    patch.oppositeHand === undefined &&
    patch.oppositeHandPatch === undefined
  );
}

export function isPingOnlyDelta(delta: GameSnapshotDelta): boolean {
  const patches = delta.playerPatches;
  if (!patches || patches.length === 0) return false;
  if (
    delta.phase !== undefined ||
    delta.settings !== undefined ||
    delta.players !== undefined ||
    delta.viewers !== undefined ||
    delta.self !== undefined ||
    delta.selfHandPatch !== undefined ||
    delta.discardTop !== undefined ||
    delta.activeColor !== undefined ||
    delta.direction !== undefined ||
    delta.currentPlayerId !== undefined ||
    delta.turnDeadline !== undefined ||
    delta.pendingChallenge !== undefined ||
    delta.pendingStack !== undefined ||
    delta.pendingBatchPlay !== undefined ||
    delta.pendingChaos !== undefined ||
    delta.pendingHandSwap !== undefined ||
    delta.pendingDraw !== undefined ||
    delta.flipSide !== undefined ||
    delta.pendingFlip !== undefined ||
    delta.roundDeal !== undefined ||
    delta.pauseReason !== undefined ||
    delta.oneWindow !== undefined ||
    delta.roundNumber !== undefined ||
    delta.drawPileCount !== undefined ||
    delta.drawPileBack !== undefined ||
    delta.actionLogAppend !== undefined ||
    delta.actionLogReplace !== undefined ||
    delta.presentationEventsAppend !== undefined ||
    delta.presentationEventsReplace !== undefined ||
    delta.roundWinnerId !== undefined ||
    delta.gameWinnerId !== undefined ||
    delta.lastStandPlacements !== undefined ||
    delta.roundScore !== undefined
  ) {
    return false;
  }
  for (let i = 0; i < patches.length; i += 1) {
    if (!isPingOnlyPlayerPatch(patches[i]!)) return false;
  }
  return true;
}

function extractPings(snapshot: GameSnapshot, prev: Record<string, number>): Record<string, number> {
  const players = snapshot.players;
  let changed = Object.keys(prev).length !== players.length;
  if (!changed) {
    for (let i = 0; i < players.length; i += 1) {
      const p = players[i]!;
      if (prev[p.id] !== p.ping) {
        changed = true;
        break;
      }
    }
  }
  if (!changed) return prev;
  const next: Record<string, number> = {};
  for (let i = 0; i < players.length; i += 1) {
    const p = players[i]!;
    next[p.id] = p.ping;
  }
  return next;
}

const MAX_VISIBLE_EVENTS = 4;
const CLOCK_OFFSET_WINDOW = 40;
const ROUND_TRIP_WINDOW = 20;
const MAX_ONE_WAY_MS = 200;
const CLOCK_STEP_MS = 5;
const MAX_CHAT_MESSAGES = 50;
export const REACTION_VISIBLE_MS = 2_600;

let nextErrorId = 0;
let nextReactionId = 0;
const reactionTimers = new Map<string, ReturnType<typeof setTimeout>>();
let clockOffsetSamples: number[] = [];
let roundTrips: number[] = [];
let oneWayMs = 0;

// serverNow is stamped when the snapshot is sent, so every sample reads
// trueOffset minus that packet's delivery delay. Rebasing on each snapshot
// makes the client's "server clock" jump by the network jitter, and scheduled
// sounds (fixed at receipt) drift apart from animations (compared against the
// live clock). The least-delayed packet in the window — the max — is the
// closest to the true offset, and it keeps the clock steady between spikes.
// Even that packet travelled for a while; half the best round trip makes up for
// it, so a One window opens at the same moment for near and far players.
function stableClockOffset(serverNow: unknown, previous: number): number {
  if (typeof serverNow !== "number") {
    return previous;
  }

  clockOffsetSamples.push(serverNow - Date.now());
  if (clockOffsetSamples.length > CLOCK_OFFSET_WINDOW) {
    clockOffsetSamples.shift();
  }
  return Math.max(...clockOffsetSamples) + oneWayMs;
}

function chaosChainKey(event: UiEvent): string | undefined {
  if (event.type !== "chaos") return undefined;
  if (event.chainId !== undefined) return `chain:${event.chainId}`;
  return event.actorId ? `legacy:${event.kind}:${event.actorId}` : undefined;
}

export function mergeVisibleUiEvents(existing: UiEvent[], incoming: UiEvent[]): UiEvent[] {
  let merged = [...existing];
  for (const event of incoming) {
    const chainKey = chaosChainKey(event);
    if (chainKey) {
      merged = merged.filter((current) => chaosChainKey(current) !== chainKey);
    }
    merged.push(event);
  }
  return merged.slice(-MAX_VISIBLE_EVENTS);
}

export const useRoomStore = create<RoomStore>((set, get) => ({
  snapshot: null,
  boardSnapshot: null,
  pingOnlySnapshot: null,
  pings: {},
  selfPing: 0,
  events: [],
  reactions: {},
  chat: [],
  error: null,
  clockOffset: 0,
  eventLockUntil: 0,
  setSnapshot: (snapshot) => {
    const prev = get().snapshot;
    if (!snapshot) {
      stopNukeCountdownAudio();
      set({ snapshot: null, boardSnapshot: null, pingOnlySnapshot: null, pings: {}, eventLockUntil: 0 });
      return;
    }

    const hadNukeCountdown = prev?.pendingChaos?.kind === "nuke" && prev.pendingChaos.phase === "countdown";
    const hasNukeCountdown = snapshot.pendingChaos?.kind === "nuke" && snapshot.pendingChaos.phase === "countdown";
    if (hadNukeCountdown && !hasNukeCountdown) {
      stopNukeCountdownAudio();
    }

    const fresh = diffSnapshots(prev, snapshot);
    const visibleEvents = fresh.filter(isVisibleUiEvent);
    const eventLockMs = eventActionLockMs(fresh);
    const nextClockOffset = stableClockOffset(snapshot.serverNow, get().clockOffset);
    playUiEventSounds(fresh, nextClockOffset);
    set((state) => ({
      snapshot,
      boardSnapshot: snapshot,
      pingOnlySnapshot: null,
      pings: extractPings(snapshot, state.pings),
      clockOffset: nextClockOffset,
      eventLockUntil: eventLockMs > 0 ? Math.max(state.eventLockUntil, Date.now() + eventLockMs) : state.eventLockUntil,
      // Keep state.events referentially stable when no visible event arrived so overlays skip ping re-renders.
      events: visibleEvents.length > 0 ? mergeVisibleUiEvents(state.events, visibleEvents) : state.events
    }));
  },
  applyDelta: (delta) => {
    const cur = get();
    const next = applySnapshotDelta(cur.snapshot, delta);
    if (!next) {
      return false;
    }
    // Zero-rerender fast path for ping-only deltas: keep boardSnapshot referentially identical
    // and skip diffSnapshots / sound scheduling completely; only PingBadge leaves wake up.
    if (cur.snapshot && isPingOnlyDelta(delta)) {
      const nextClockOffset = stableClockOffset(next.serverNow, cur.clockOffset);
      const baseBoard = cur.snapshot === cur.pingOnlySnapshot ? cur.boardSnapshot : cur.snapshot;
      set((state) => {
        let nextPings = state.pings;
        const patches = delta.playerPatches!;
        let copied = false;
        for (let i = 0; i < patches.length; i += 1) {
          const p = patches[i]!;
          if (nextPings[p.id] !== p.ping) {
            if (!copied) {
              nextPings = { ...state.pings };
              copied = true;
            }
            nextPings[p.id] = p.ping!;
          }
        }
        return {
          snapshot: next,
          boardSnapshot: baseBoard,
          pingOnlySnapshot: next,
          pings: nextPings,
          clockOffset: nextClockOffset
        };
      });
      return true;
    }
    cur.setSnapshot(next);
    return true;
  },
  dismissEvent: (id) => set((state) => ({ events: state.events.filter((event) => event.id !== id) })),
  showReaction: ({ playerId, emoteId }) => {
    if (!playerId || !EMOTE_IDS.includes(emoteId)) return;

    clearTimeout(reactionTimers.get(playerId));
    nextReactionId += 1;
    const reaction = { id: nextReactionId, emoteId };
    set((state) => ({ reactions: { ...state.reactions, [playerId]: reaction } }));
    reactionTimers.set(playerId, setTimeout(() => {
      reactionTimers.delete(playerId);
      set((state) => {
        const { [playerId]: _expired, ...rest } = state.reactions;
        return { reactions: rest };
      });
    }, REACTION_VISIBLE_MS));
  },
  addChat: (message) => set((state) => ({ chat: [...state.chat, message].slice(-MAX_CHAT_MESSAGES) })),
  noteRoundTrip: (ms) => {
    if (!Number.isFinite(ms) || ms < 0) return;
    const rounded = ms > 0 ? Math.max(1, Math.round(ms)) : 0;
    roundTrips.push(ms);
    if (roundTrips.length > ROUND_TRIP_WINDOW) roundTrips.shift();
    const next = Math.min(MAX_ONE_WAY_MS, Math.min(...roundTrips) / 2);
    const shouldUpdateOffset = clockOffsetSamples.length > 0 && Math.abs(next - oneWayMs) >= CLOCK_STEP_MS;
    if (shouldUpdateOffset) {
      oneWayMs = next;
    }
    const prevSelfPing = get().selfPing;
    if (!shouldUpdateOffset && prevSelfPing === rounded) return;
    set(
      shouldUpdateOffset
        ? { clockOffset: Math.max(...clockOffsetSamples) + oneWayMs, selfPing: rounded }
        : { selfPing: rounded }
    );
  },
  setError: (message, code) => {
    if (!message) {
      set({ error: null });
      return;
    }

    nextErrorId += 1;
    set({ error: { id: nextErrorId, message, ...(code ? { code } : {}) } });
  },
  reset: () => {
    stopNukeCountdownAudio();
    clockOffsetSamples = [];
    roundTrips = [];
    oneWayMs = 0;
    for (const timer of reactionTimers.values()) clearTimeout(timer);
    reactionTimers.clear();
    set({
      snapshot: null,
      boardSnapshot: null,
      pingOnlySnapshot: null,
      pings: {},
      selfPing: 0,
      events: [],
      reactions: {},
      chat: [],
      error: null,
      clockOffset: 0,
      eventLockUntil: 0
    });
  }
}));
