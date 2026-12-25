"use client";

import { create } from "zustand";
import { applySnapshotDelta, EMOTE_IDS, type EmoteId, type EmoteMessage, type GameSnapshot, type GameSnapshotDelta } from "@congcard/shared/protocol";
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
  events: UiEvent[];
  /** Latest reaction per player id; entries remove themselves after REACTION_VISIBLE_MS. */
  reactions: Record<string, ActiveReaction>;
  error: RoomError | null;
  /** serverNow - Date.now(); add to local time to get server time. */
  clockOffset: number;
  eventLockUntil: number;
  setSnapshot: (snapshot: GameSnapshot | null) => void;
  applyDelta: (delta: GameSnapshotDelta) => boolean;
  dismissEvent: (id: number) => void;
  showReaction: (message: EmoteMessage) => void;
  setError: (message: string, code?: string) => void;
  reset: () => void;
}

const MAX_VISIBLE_EVENTS = 4;
const CLOCK_OFFSET_WINDOW = 40;
export const REACTION_VISIBLE_MS = 2_600;

let nextErrorId = 0;
let nextReactionId = 0;
const reactionTimers = new Map<string, ReturnType<typeof setTimeout>>();
let clockOffsetSamples: number[] = [];

// serverNow is stamped when the snapshot is sent, so every sample reads
// trueOffset minus that packet's delivery delay. Rebasing on each snapshot
// makes the client's "server clock" jump by the network jitter, and scheduled
// sounds (fixed at receipt) drift apart from animations (compared against the
// live clock). The least-delayed packet in the window — the max — is the
// closest to the true offset, and it keeps the clock steady between spikes.
function stableClockOffset(serverNow: unknown, previous: number): number {
  if (typeof serverNow !== "number") {
    return previous;
  }

  clockOffsetSamples.push(serverNow - Date.now());
  if (clockOffsetSamples.length > CLOCK_OFFSET_WINDOW) {
    clockOffsetSamples.shift();
  }
  return Math.max(...clockOffsetSamples);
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
  events: [],
  reactions: {},
  error: null,
  clockOffset: 0,
  eventLockUntil: 0,
  setSnapshot: (snapshot) => {
    const prev = get().snapshot;
    if (!snapshot) {
      stopNukeCountdownAudio();
      set({ snapshot: null, eventLockUntil: 0 });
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
      clockOffset: nextClockOffset,
      eventLockUntil: eventLockMs > 0 ? Math.max(state.eventLockUntil, Date.now() + eventLockMs) : state.eventLockUntil,
      // Keep state.events referentially stable when no visible event arrived so overlays skip ping re-renders.
      events: visibleEvents.length > 0 ? mergeVisibleUiEvents(state.events, visibleEvents) : state.events
    }));
  },
  applyDelta: (delta) => {
    const next = applySnapshotDelta(get().snapshot, delta);
    if (!next) {
      return false;
    }
    get().setSnapshot(next);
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
    for (const timer of reactionTimers.values()) clearTimeout(timer);
    reactionTimers.clear();
    set({ snapshot: null, events: [], reactions: {}, error: null, clockOffset: 0, eventLockUntil: 0 });
  }
}));
