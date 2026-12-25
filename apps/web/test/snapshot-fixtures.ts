import { DEFAULT_ROOM_SETTINGS, type Card, type GameSnapshot, type PublicPlayer, type RoomSettings } from "@congcard/shared";

// Kept apart from game-fixtures, which loads the whole board.

export function card(id: string, color: Card["color"], value: Card["value"]): Card {
  return { id, color, value, deckIndex: 0 };
}

export function player(id: string, seat: number, extra: Partial<PublicPlayer> = {}): PublicPlayer {
  return {
    id,
    nickname: id,
    avatarId: "sun",
    seat,
    cardCount: 4,
    score: 0,
    connected: true,
    away: false,
    isHost: seat === 0,
    ready: false,
    calledOne: false,
    autoPlay: false,
    missedDisconnectedTurns: 0,
    ping: 0,
    ...extra
  };
}

/** Four seated players; "Me" is the local one. */
export function gameSnapshot(overrides: Partial<GameSnapshot> = {}, settings: Partial<RoomSettings> = {}): GameSnapshot {
  return {
    seq: 1,
    code: "ABC234",
    phase: "playing",
    settings: { ...DEFAULT_ROOM_SETTINGS, ...settings },
    players: [player("Me", 0), player("Budi", 1), player("Rani", 2), player("Citra", 3)],
    viewers: [],
    self: { id: "Me", role: "player", hand: [card("red-1", "red", 1), card("blue-9", "blue", 9)] },
    discardTop: card("top", "red", 7),
    activeColor: "red",
    direction: 1,
    currentPlayerId: "Me",
    roundNumber: 1,
    drawPileCount: 60,
    actionLog: [],
    ...overrides
  };
}
