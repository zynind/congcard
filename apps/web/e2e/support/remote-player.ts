import { Client, type Room } from "@colyseus/sdk";
import type { Card, Color, GameSnapshot } from "@congcard/shared";
import { canPlayCard, isEffectBlocking, needsColor } from "../../src/lib/rules";

const GAME_URL = process.env.E2E_GAME_URL ?? "ws://127.0.0.1:2567";
const THINK_MS = 220;

/** A seat without a browser: it plays through the same messages the UI sends, at a fraction of the cost. */
export interface RemotePlayer {
  name: string;
  actions: Record<string, number>;
  errors: string[];
  /** Kinds of presentation events the server announced so far. */
  seen: Set<string>;
  snapshot(): GameSnapshot | null;
  send(type: string, payload?: unknown): void;
  leave(): Promise<void>;
}

export async function joinRemotely(roomId: string, name: string, avatarId = "moon"): Promise<RemotePlayer> {
  const room: Room = await new Client(GAME_URL).joinById(roomId, { nickname: name, avatarId });
  const actions: Record<string, number> = {};
  const errors: string[] = [];
  const seen = new Set<string>();
  let latest: GameSnapshot | null = null;
  let clockOffset = 0;

  room.onMessage("state", (snapshot: GameSnapshot) => {
    latest = snapshot;
    for (const event of snapshot.presentationEvents ?? []) seen.add(event.kind);
    clockOffset = (snapshot.serverNow ?? Date.now()) - Date.now();
  });
  room.onMessage("error", (payload: { code?: string }) => {
    errors.push(payload.code ?? "unknown");
  });
  room.onMessage("chat.emote", () => undefined);

  const send = (type: string, payload?: unknown): void => {
    actions[type] = (actions[type] ?? 0) + 1;
    room.send(type, payload);
  };
  let lastSeq = -1;
  const timer = setInterval(() => {
    if (!latest || latest.seq === lastSeq) return;
    const move = nextMove(latest, Date.now() + clockOffset);
    if (!move) return;
    lastSeq = latest.seq;
    send(move.type, move.payload);
  }, THINK_MS);

  return {
    name,
    actions,
    errors,
    seen,
    snapshot: () => latest,
    send,
    leave: async () => {
      clearInterval(timer);
      await room.leave().catch(() => undefined);
    }
  };
}

function nextMove(snapshot: GameSnapshot, now: number): { type: string; payload?: unknown } | null {
  const self = snapshot.self;
  if (!self || self.role !== "player" || snapshot.phase !== "playing" || snapshot.pauseReason) return null;

  const swap = snapshot.pendingHandSwap;
  if (swap) {
    return swap.phase === "chooseTarget" && swap.actorId === self.id
      ? { type: "game.chooseSwapTarget", payload: { targetId: swap.eligibleTargetIds![0] } }
      : null;
  }
  const chaos = snapshot.pendingChaos;
  if (chaos?.chooserId === self.id) {
    if (chaos.phase === "chooseTarget") return { type: "game.chooseChaosTarget", payload: { targetId: chaos.eligibleTargetIds![0] } };
    if (chaos.phase === "chooseCard") return { type: "game.chooseChaosCard", payload: { cardId: chaos.selectableCards![0]!.id } };
  }
  if (isEffectBlocking(snapshot) || snapshot.pendingFlip || snapshot.pendingBatchPlay) return null;
  if (snapshot.oneWindow) {
    const mine = snapshot.oneWindow.playerId === self.id && !snapshot.oneWindow.callPending;
    return mine && now >= snapshot.oneWindow.opensAt ? { type: "game.callOne" } : null;
  }
  if (snapshot.pendingDraw) {
    const hunting = snapshot.pendingDraw.playerId === self.id && snapshot.pendingDraw.mode === "choice";
    return hunting ? { type: "game.chooseColorDraw", payload: { mode: "auto" } } : null;
  }

  const card = self.hand.find((item) => canPlayCard(snapshot, item));
  if (card && snapshot.currentPlayerId === self.id) {
    return { type: "game.playCard", payload: { cardId: card.id, ...(needsColor(card) ? { declaredColor: bestColor(self.hand, snapshot) } : {}) } };
  }
  if (snapshot.pendingChallenge) {
    return snapshot.pendingChallenge.challengerId === self.id ? { type: "game.challenge", payload: { accept: false } } : null;
  }
  if (snapshot.currentPlayerId !== self.id) return null;
  return self.drawnCardId ? { type: "game.playDrawn", payload: { play: false } } : { type: "game.drawCard" };
}

function bestColor(hand: Card[], snapshot: GameSnapshot): Color {
  const colors: Color[] = snapshot.flipSide === "dark" ? ["orange", "cyan", "purple", "pink"] : ["red", "yellow", "green", "blue"];
  const count = (color: Color): number => hand.filter((card) => card.color === color).length;
  return [...colors].sort((a, b) => count(b) - count(a))[0]!;
}
