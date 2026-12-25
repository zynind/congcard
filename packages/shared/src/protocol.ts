export const LIGHT_COLORS = ["red", "yellow", "green", "blue"] as const;
export const DARK_COLORS = ["orange", "cyan", "purple", "pink"] as const;
export const COLORS = [...LIGHT_COLORS, ...DARK_COLORS] as const;
export type Color = (typeof COLORS)[number];
export type FlipSide = "light" | "dark";

export const ROOM_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const ROOM_CODE_LENGTH = 6;
export const ROOM_CODE_PATTERN = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

export function normalizeRoomCode(code: string): string {
  return code.trim().toUpperCase();
}

export const AVATARS = [
  "sun",
  "moon",
  "star",
  "bolt",
  "leaf",
  "wave",
  "flame",
  "stone",
  "comet",
  "spark",
  "cloud",
  "gem"
] as const;

export const CARD_VALUES = [
  0,
  1,
  2,
  3,
  4,
  5,
  6,
  7,
  8,
  9,
  "skip",
  "reverse",
  "draw1",
  "draw2",
  "draw5",
  "flip",
  "wild",
  "wild2",
  "wild3",
  "wild4",
  "wildColor",
  "flashbang",
  "throwup",
  "steal",
  "favor",
  "peek",
  "vote",
  "chaosCard",
  "timeskip",
  "mirror",
  "pandemic",
  "magnet",
  "jackpot",
  "roulette",
  "nuke",
  "mime"
] as const;

export type CardValue = (typeof CARD_VALUES)[number];

export const MODE_IDS = ["standard", "zeroSeven", "flip", "chaos"] as const;
export type ModeId = (typeof MODE_IDS)[number];

export const EMOTE_IDS = ["hello", "nice", "oops", "close", "gg"] as const;
export type EmoteId = (typeof EMOTE_IDS)[number];
export const EMOTE_COOLDOWN_MS = 1_500;

export const TEAM_PLAYER_COUNT = 4;
export type Team = 0 | 1;

/** Chaos and Last Stand knock players out one by one, which leaves no pair to win together. */
export function supportsTeams(modeId: ModeId, scoreTarget: ScoreTarget): boolean {
  return modeId !== "chaos" && scoreTarget !== "lastStand";
}

export const ACTIVE_CHAOS_SPECIAL_VALUES = [
  "flashbang",
  "steal",
  "favor",
  "peek",
  "timeskip",
  "nuke"
] as const satisfies readonly CardValue[];

export const ALL_CHAOS_SPECIAL_VALUES = [
  "flashbang",
  "steal",
  "favor",
  "peek",
  "vote",
  "chaosCard",
  "timeskip",
  "mirror",
  "pandemic",
  "magnet",
  "jackpot",
  "roulette",
  "nuke",
  "mime"
] as const satisfies readonly CardValue[];

export const CHAOS_SPECIAL_VALUES = ["throwup", ...ACTIVE_CHAOS_SPECIAL_VALUES] as const satisfies readonly CardValue[];

const ACTIVE_CHAOS_SPECIAL_SET = new Set<CardValue>(ACTIVE_CHAOS_SPECIAL_VALUES);
const ALL_CHAOS_SPECIAL_SET = new Set<CardValue>(ALL_CHAOS_SPECIAL_VALUES);
const MEME_VALUE_SET = new Set<CardValue>(CHAOS_SPECIAL_VALUES);

export function isActiveChaosSpecialValue(value: CardValue): value is ActiveChaosSpecialValue {
  return typeof value === "string" && ACTIVE_CHAOS_SPECIAL_SET.has(value);
}

export function isAnyChaosSpecialValue(value: CardValue): boolean {
  return typeof value === "string" && ALL_CHAOS_SPECIAL_SET.has(value);
}

export function isMemeCardValue(value: CardValue): boolean {
  return typeof value === "string" && MEME_VALUE_SET.has(value);
}

export function isNukeBlockedCard(card: Pick<Card, "color" | "value">): boolean {
  return card.color === null || card.value === "throwup" || isAnyChaosSpecialValue(card.value);
}

export function needsDeclaredColor(card: Pick<Card, "value">): boolean {
  const v = card.value;
  return v === "wild" || v === "wild2" || v === "wild3" || v === "wild4" || v === "wildColor";
}

export function stackDrawAmount(card: Pick<Card, "value">): number | null {
  switch (card.value) {
    case "draw1":
    case "wildColor":
      return 1;
    case "draw2":
    case "wild2":
      return 2;
    case "wild3":
      return 3;
    case "wild4":
      return 4;
    case "draw5":
      return 5;
    default:
      return null;
  }
}

export function isBatchableValue(value: CardValue): boolean {
  return value !== "throwup" && !isAnyChaosSpecialValue(value);
}

export function isNukeCountdownActive(state: { pendingChaos?: { kind: ChaosEffectKind; phase: PendingChaosPhase } }): boolean {
  const chaos = state.pendingChaos;
  return Boolean(chaos && chaos.kind === "nuke" && chaos.phase === "countdown");
}

export function isEffectBlocking(state: {
  pendingChaos?: { kind: ChaosEffectKind; phase: PendingChaosPhase };
  pendingHandSwap?: unknown;
}): boolean {
  return Boolean(state.pendingHandSwap || (state.pendingChaos && !isNukeCountdownActive(state)));
}
export type ChaosSpecialValue = (typeof CHAOS_SPECIAL_VALUES)[number];
export type ChaosSpecialSpawnMode = "fixed" | "percentage";
export interface ChaosModeOptions {
  chaosSpecialSpawnMode: ChaosSpecialSpawnMode;
  chaosSpecialSpawnPercent: number;
}
export type ModeOptions = Record<string, unknown> & Partial<ChaosModeOptions>;
export const DEFAULT_CHAOS_SPECIAL_SPAWN_MODE: ChaosSpecialSpawnMode = "fixed";
export const DEFAULT_CHAOS_SPECIAL_SPAWN_PERCENT = 16;

export function getChaosSpecialSpawnMode(modeOptions?: Record<string, unknown>): ChaosSpecialSpawnMode {
  return modeOptions?.chaosSpecialSpawnMode === "percentage" ? "percentage" : DEFAULT_CHAOS_SPECIAL_SPAWN_MODE;
}

export function getChaosSpecialSpawnPercent(modeOptions?: Record<string, unknown>): number {
  const value = typeof modeOptions?.chaosSpecialSpawnPercent === "number"
    ? modeOptions.chaosSpecialSpawnPercent
    : DEFAULT_CHAOS_SPECIAL_SPAWN_PERCENT;
  return Math.min(100, Math.max(0, Math.round(value)));
}

export function normalizeChaosModeOptions(modeOptions?: Record<string, unknown>): Record<string, unknown> {
  return {
    ...(modeOptions ?? {}),
    chaosSpecialSpawnMode: getChaosSpecialSpawnMode(modeOptions),
    chaosSpecialSpawnPercent: getChaosSpecialSpawnPercent(modeOptions)
  };
}

export type ActiveChaosSpecialValue = (typeof ACTIVE_CHAOS_SPECIAL_VALUES)[number];
export type ChaosEffectKind = ActiveChaosSpecialValue | "throwup";
export type PendingChaosPhase =
  | "opening"
  | "chooseTarget"
  | "chooseCard"
  | "reveal"
  | "sequence"
  | "autoplay"
  | "countdown"
  | "detonating";
export type GamePhase = "lobby" | "dealing" | "playing" | "roundEnd" | "gameEnd";
export type Direction = 1 | -1;
export type ScoreTarget = 0 | 500 | "lastStand";
export type ParticipantRole = "player" | "waiting" | "spectator";
export type PauseReason = "notEnoughAvailablePlayers";
export type AbsentPlayerAction = "none" | "draw" | "autoplay";
export type ActionType =
  | "playCard"
  | "drawCard"
  | "playDrawn"
  | "callOne"
  | "catchOne"
  | "challenge";

export interface Card {
  id: string;
  color: Color | null;
  value: CardValue;
  deckIndex: number;
  side?: FlipSide;
}

export interface VisibleCardFace {
  color: Color | null;
  value: CardValue;
  side?: FlipSide;
}

export interface OpponentCardFace extends VisibleCardFace {
  trackingId: string;
}

export interface ChaosSelectableCard extends VisibleCardFace {
  id: string;
  trackingId: string;
}

export interface RoomSettings {
  modeId: ModeId;
  maxPlayers: number;
  turnTimeoutSec: number;
  scoreTarget: ScoreTarget;
  allowMidGameJoin: boolean;
  jumpInEnabled: boolean;
  stackingEnabled: boolean;
  /** A Skip or Reverse in the active color redirects a pending draw penalty. */
  deflectEnabled: boolean;
  /** Two pairs in alternating seats; only honoured where supportsTeams() allows it. */
  teamsEnabled: boolean;
  challengeEnabled: boolean;
  callEnabled: boolean;
  batchEnabled: boolean;
  keyboardShortcutsEnabled: boolean;
  absentPlayerAction: AbsentPlayerAction;
  autoPlayCallOne: boolean;
  deckBoxes: number;
  modeOptions: ModeOptions;
}

export type RoomSettingsInput = {
  modeId?: RoomSettings["modeId"] | undefined;
  maxPlayers?: RoomSettings["maxPlayers"] | undefined;
  turnTimeoutSec?: RoomSettings["turnTimeoutSec"] | undefined;
  scoreTarget?: RoomSettings["scoreTarget"] | undefined;
  allowMidGameJoin?: RoomSettings["allowMidGameJoin"] | undefined;
  jumpInEnabled?: RoomSettings["jumpInEnabled"] | undefined;
  stackingEnabled?: RoomSettings["stackingEnabled"] | undefined;
  deflectEnabled?: RoomSettings["deflectEnabled"] | undefined;
  teamsEnabled?: RoomSettings["teamsEnabled"] | undefined;
  challengeEnabled?: RoomSettings["challengeEnabled"] | undefined;
  callEnabled?: RoomSettings["callEnabled"] | undefined;
  batchEnabled?: RoomSettings["batchEnabled"] | undefined;
  keyboardShortcutsEnabled?: RoomSettings["keyboardShortcutsEnabled"] | undefined;
  absentPlayerAction?: RoomSettings["absentPlayerAction"] | undefined;
  autoPlayCallOne?: RoomSettings["autoPlayCallOne"] | undefined;
  deckBoxes?: RoomSettings["deckBoxes"] | undefined;
  modeOptions?: RoomSettings["modeOptions"] | undefined;
};

export interface PublicPlayer {
  id: string;
  nickname: string;
  avatarId: string;
  seat: number;
  cardCount: number;
  score: number;
  connected: boolean;
  away: boolean;
  isHost: boolean;
  ready: boolean;
  calledOne: boolean;
  autoPlay: boolean;
  missedDisconnectedTurns: number;
  finishedRank?: number;
  chaosBusted?: boolean;
  ping: number;
  team?: Team;
  oppositeHand?: OpponentCardFace[];
}

export interface PrivatePlayerState {
  id: string;
  role: ParticipantRole;
  hand: Card[];
  drawnCardId?: string;
  resumeToken?: string;
}

export interface PublicViewer {
  id: string;
  nickname: string;
  avatarId: string;
  connected: boolean;
  role: Exclude<ParticipantRole, "player">;
}

export interface PendingChallenge {
  kind?: "wild3" | "wild4";
  offenderId: string;
  challengerId: string;
  declaredColor: Color;
  drawCount?: number;
}

export interface OneWindow {
  playerId: string;
  opensAt: number;
  deadline: number;
  callPending?: boolean;
  callResolvesAt?: number;
}

export interface PendingStack {
  kind: "draw1" | "draw2" | "draw5" | "wild2" | "wild3" | "wild4" | "wildColor";
  targetPlayerId: string;
  totalDraw: number;
  targetColor?: Color;
  challengeable?: boolean;
  offenderId?: string;
  declaredColor?: Color;
  roundWinnerId?: string;
}

export interface PendingBatchPlay {
  id: number;
  playerId: string;
  cards: Card[];
  declaredColor?: Color;
  startsAt: number;
  cardIntervalMs: number;
  resolvesAt: number;
}

export interface PendingChaosState {
  id: number;
  kind: ChaosEffectKind;
  phase: PendingChaosPhase;
  actorId: string;
  targetId?: string;
  chooserId?: string;
  eligibleTargetIds?: string[];
  selectableCards?: ChaosSelectableCard[];
  revealedHands?: Record<string, ChaosSelectableCard[]>;
  affectedCards?: Card[];
  collectedCards?: Card[];
  autoTargetIds?: string[];
  countdownEndsAt?: number;
  detonationEndsAt?: number;
  punishedPlayerId?: string;
  startsAt: number;
  resolvesAt?: number;
}

export type HandSwapKind = "swap" | "rotate";

/** A 7 trades two whole hands, a 0 passes every hand one seat along the turn direction. */
export interface PendingHandSwapState {
  id: number;
  kind: HandSwapKind;
  phase: "chooseTarget" | "moving";
  actorId: string;
  targetId?: string;
  eligibleTargetIds?: string[];
  startsAt: number;
  resolvesAt: number;
}

export interface EmoteMessage {
  playerId: string;
  emoteId: EmoteId;
}

export interface PendingFlip {
  id: number;
  playerId: string;
  fromSide: FlipSide;
  toSide: FlipSide;
  transitionTimes: number[];
  resolvesAt: number;
  opening?: boolean;
}

export type DrawReason = "turn" | "penalty" | "challenge" | "catch" | "timeout" | "autoplay" | "opening" | "colorHunt";
export type DrawMode = "choice" | "manual" | "auto";

export interface PendingDrawReveal {
  id: number;
  index: number;
  startsAt: number;
  revealsAt: number;
  resolvesAt: number;
  visibleCard?: VisibleCardFace;
}

export interface PendingDrawState {
  playerId: string;
  reason: DrawReason;
  mode: DrawMode;
  drawnCount: number;
  totalCount?: number;
  targetColor?: Color;
  requiredMatches?: number;
  matchesFound?: number;
  deadline?: number;
  reveal?: PendingDrawReveal;
  revealedCards?: VisibleCardFace[];
  settlesAt?: number;
}

export type RoundDealStage = "shuffleChoice" | "manual" | "auto" | "opening";

export type RoundDealEvent =
  | {
      id: number;
      kind: "shuffle";
      playerId: string;
      startsAt: number;
      resolvesAt: number;
    }
  | {
      id: number;
      kind: "deal";
      targetPlayerIds: string[];
      startsAt: number;
      cardIntervalMs: number;
      resolvesAt: number;
    }
  | {
      id: number;
      kind: "opening";
      card: Card;
      startsAt: number;
      resolvesAt: number;
    };

export interface RoundDealState {
  dealerPlayerId?: string;
  firstPlayerId: string;
  stage: RoundDealStage;
  cardsPerPlayer: number;
  readyPlayerCount: number;
  totalPlayerCount: number;
  inactivityDeadline?: number;
  event?: RoundDealEvent;
}

export interface LastStandPlacement {
  playerId: string;
  rank: number;
  finishedAt: number;
  isLoser?: boolean;
}

export interface GameLogEntry {
  seq: number;
  type:
    | "room"
    | "play"
    | "batch"
    | "deal"
    | "draw"
    | "skip"
    | "reverse"
    | "wild"
    | "challenge"
    | "one"
    | "round"
    | "error";
  message: string;
  at: number;
}

export type PresentationEventKind =
  | "cardPlayed"
  | "draw"
  | "penalty"
  | "skip"
  | "reverse"
  | "wild"
  | "stack"
  | "batch"
  | "challenge"
  | "one"
  | "catch"
  | "deal"
  | "shuffle"
  | "flip"
  | "chaos"
  | "chaosBust"
  | "handSwap"
  | "handRotate"
  | "deflect"
  | "pause"
  | "resume"
  | "roundEnd";

export interface PresentationEvent {
  id: number;
  seq: number;
  kind: PresentationEventKind;
  chainId?: number;
  actorId?: string;
  targetIds?: string[];
  cardValue?: CardValue;
  chaosKind?: ChaosEffectKind;
  phase?: PendingChaosPhase;
  color?: Color;
  amount?: number;
  level?: number;
  startsAt: number;
  resolvesAt: number;
}

export interface RoundScorePlayer {
  playerId: string;
  cardCount: number;
  handValue: number;
  numberPoints: number;
  actionPoints: number;
  wildPoints: number;
}

export interface RoundScoreBreakdown {
  winnerId: string;
  winnerTeam?: Team;
  total: number;
  isGameEnd: boolean;
  players: RoundScorePlayer[];
}

export interface GameSnapshot {
  seq: number;
  /** Monotonic per-room broadcast frame ID used as the base key for state.delta patches. */
  frameId?: number;
  /** Server wall-clock at snapshot time; clients use it to offset their own
   * clock so deadlines/windows count down in sync with the server. */
  serverNow?: number;
  code: string;
  phase: GamePhase;
  settings: RoomSettings;
  players: PublicPlayer[];
  viewers: PublicViewer[];
  self?: PrivatePlayerState;
  discardTop?: Card;
  activeColor?: Color;
  direction: Direction;
  currentPlayerId?: string;
  turnDeadline?: number;
  pendingChallenge?: PendingChallenge;
  pendingStack?: PendingStack;
  pendingBatchPlay?: PendingBatchPlay;
  pendingChaos?: PendingChaosState;
  pendingHandSwap?: PendingHandSwapState;
  pendingDraw?: PendingDrawState;
  flipSide?: FlipSide;
  pendingFlip?: PendingFlip;
  roundDeal?: RoundDealState;
  pauseReason?: PauseReason;
  oneWindow?: OneWindow;
  roundNumber: number;
  drawPileCount: number;
  drawPileBack?: OpponentCardFace;
  actionLog: GameLogEntry[];
  presentationEvents?: PresentationEvent[];
  roundWinnerId?: string;
  gameWinnerId?: string;
  lastStandPlacements?: LastStandPlacement[];
  roundScore?: RoundScoreBreakdown;
}

export interface OppositeHandPatch {
  remove?: string[];
  add?: OpponentCardFace[];
}

export interface SelfHandPatch {
  remove?: string[];
  add?: Card[];
  drawnCardId?: string | null;
}

export interface PlayerDelta {
  id: string;
  nickname?: string;
  avatarId?: string;
  seat?: number;
  cardCount?: number;
  score?: number;
  connected?: boolean;
  away?: boolean;
  isHost?: boolean;
  ready?: boolean;
  calledOne?: boolean;
  autoPlay?: boolean;
  missedDisconnectedTurns?: number;
  ping?: number;
  finishedRank?: number | null;
  chaosBusted?: boolean | null;
  team?: Team | null;
  oppositeHand?: OpponentCardFace[] | null;
  oppositeHandPatch?: OppositeHandPatch;
}

export interface GameSnapshotDelta {
  baseFrameId: number;
  frameId: number;
  seq: number;
  serverNow: number;
  phase?: GamePhase;
  settings?: RoomSettings;
  players?: PublicPlayer[];
  playerPatches?: PlayerDelta[];
  viewers?: PublicViewer[];
  self?: PrivatePlayerState | null;
  selfHandPatch?: SelfHandPatch;
  discardTop?: Card | null;
  activeColor?: Color | null;
  direction?: Direction;
  currentPlayerId?: string | null;
  turnDeadline?: number | null;
  pendingChallenge?: PendingChallenge | null;
  pendingStack?: PendingStack | null;
  pendingBatchPlay?: PendingBatchPlay | null;
  pendingChaos?: PendingChaosState | null;
  pendingHandSwap?: PendingHandSwapState | null;
  pendingDraw?: PendingDrawState | null;
  flipSide?: FlipSide | null;
  pendingFlip?: PendingFlip | null;
  roundDeal?: RoundDealState | null;
  pauseReason?: PauseReason | null;
  oneWindow?: OneWindow | null;
  roundNumber?: number;
  drawPileCount?: number;
  drawPileBack?: OpponentCardFace | null;
  actionLogAppend?: GameLogEntry[];
  actionLogReplace?: GameLogEntry[];
  presentationEventsAppend?: PresentationEvent[];
  presentationEventsReplace?: PresentationEvent[];
  roundWinnerId?: string | null;
  gameWinnerId?: string | null;
  lastStandPlacements?: LastStandPlacement[] | null;
  roundScore?: RoundScoreBreakdown | null;
}

const SNAPSHOT_ACTION_LOG_LIMIT = 30;
const SNAPSHOT_PRESENTATION_EVENT_LIMIT = 32;

function applyOptionalField<T extends object, K extends keyof T>(
  target: T,
  key: K,
  value: T[K] | null | undefined
): void {
  if (value === undefined) return;
  if (value === null) {
    delete target[key];
  } else {
    target[key] = value;
  }
}

function applyListPatch<T>(
  base: readonly T[],
  remove: readonly string[] | undefined,
  add: readonly T[] | undefined,
  getId: (item: T) => string
): T[] {
  const addLen = add?.length ?? 0;
  const remLen = remove?.length ?? 0;

  if (remLen === 0) {
    if (addLen === 0) return base.slice();
    const out = new Array<T>(base.length + addLen);
    for (let i = 0; i < base.length; i += 1) out[i] = base[i]!;
    for (let i = 0; i < addLen; i += 1) out[base.length + i] = add![i]!;
    return out;
  }

  if (remLen === 1) {
    const rmId = remove![0]!;
    const out: T[] = [];
    for (let i = 0; i < base.length; i += 1) {
      const item = base[i]!;
      if (getId(item) !== rmId) out.push(item);
    }
    for (let i = 0; i < addLen; i += 1) out.push(add![i]!);
    return out;
  }

  const removeSet = new Set(remove);
  const out: T[] = [];
  for (let i = 0; i < base.length; i += 1) {
    const item = base[i]!;
    if (!removeSet.has(getId(item))) out.push(item);
  }
  for (let i = 0; i < addLen; i += 1) out.push(add![i]!);
  return out;
}

function appendBounded<T>(base: readonly T[], extra: readonly T[], limit: number): T[] {
  const total = base.length + extra.length;
  if (total <= limit) {
    const out = new Array<T>(total);
    for (let i = 0; i < base.length; i += 1) out[i] = base[i]!;
    for (let i = 0; i < extra.length; i += 1) out[base.length + i] = extra[i]!;
    return out;
  }
  if (extra.length >= limit) {
    return extra.slice(extra.length - limit);
  }
  const keepBase = limit - extra.length;
  const baseStart = base.length - keepBase;
  const out = new Array<T>(limit);
  for (let i = 0; i < keepBase; i += 1) out[i] = base[baseStart + i]!;
  for (let i = 0; i < extra.length; i += 1) out[keepBase + i] = extra[i]!;
  return out;
}

function applyPlayerPatch(player: PublicPlayer, patch: PlayerDelta): PublicPlayer {
  const nextPlayer: PublicPlayer = { ...player };
  if (patch.nickname !== undefined) nextPlayer.nickname = patch.nickname;
  if (patch.avatarId !== undefined) nextPlayer.avatarId = patch.avatarId;
  if (patch.seat !== undefined) nextPlayer.seat = patch.seat;
  if (patch.cardCount !== undefined) nextPlayer.cardCount = patch.cardCount;
  if (patch.score !== undefined) nextPlayer.score = patch.score;
  if (patch.connected !== undefined) nextPlayer.connected = patch.connected;
  if (patch.away !== undefined) nextPlayer.away = patch.away;
  if (patch.isHost !== undefined) nextPlayer.isHost = patch.isHost;
  if (patch.ready !== undefined) nextPlayer.ready = patch.ready;
  if (patch.calledOne !== undefined) nextPlayer.calledOne = patch.calledOne;
  if (patch.autoPlay !== undefined) nextPlayer.autoPlay = patch.autoPlay;
  if (patch.missedDisconnectedTurns !== undefined) nextPlayer.missedDisconnectedTurns = patch.missedDisconnectedTurns;
  if (patch.ping !== undefined) nextPlayer.ping = patch.ping;
  applyOptionalField(nextPlayer, "finishedRank", patch.finishedRank);
  applyOptionalField(nextPlayer, "chaosBusted", patch.chaosBusted);
  applyOptionalField(nextPlayer, "team", patch.team);
  if (patch.oppositeHand !== undefined) {
    applyOptionalField(nextPlayer, "oppositeHand", patch.oppositeHand);
  } else if (patch.oppositeHandPatch && nextPlayer.oppositeHand) {
    nextPlayer.oppositeHand = applyListPatch(
      nextPlayer.oppositeHand,
      patch.oppositeHandPatch.remove,
      patch.oppositeHandPatch.add,
      (face) => face.trackingId
    );
  }
  return nextPlayer;
}

export function applySnapshotDelta(base: GameSnapshot | null, delta: GameSnapshotDelta): GameSnapshot | null {
  if (!base || base.frameId === undefined || base.frameId !== delta.baseFrameId) {
    return null;
  }

  let players = base.players;
  if (delta.players !== undefined) {
    players = delta.players;
  } else if (delta.playerPatches && delta.playerPatches.length > 0) {
    const patches = delta.playerPatches;
    const basePlayers = base.players;
    const nextPlayers = new Array<PublicPlayer>(basePlayers.length);
    if (patches.length === 1) {
      const single = patches[0]!;
      const singleId = single.id;
      for (let i = 0; i < basePlayers.length; i += 1) {
        const player = basePlayers[i]!;
        nextPlayers[i] = player.id === singleId ? applyPlayerPatch(player, single) : player;
      }
    } else if (patches.length === 2) {
      const p0 = patches[0]!;
      const p1 = patches[1]!;
      for (let i = 0; i < basePlayers.length; i += 1) {
        const player = basePlayers[i]!;
        nextPlayers[i] =
          player.id === p0.id ? applyPlayerPatch(player, p0) : player.id === p1.id ? applyPlayerPatch(player, p1) : player;
      }
    } else {
      const patchById = new Map<string, PlayerDelta>();
      for (let i = 0; i < patches.length; i += 1) {
        const patch = patches[i]!;
        patchById.set(patch.id, patch);
      }
      for (let i = 0; i < basePlayers.length; i += 1) {
        const player = basePlayers[i]!;
        const patch = patchById.get(player.id);
        nextPlayers[i] = patch ? applyPlayerPatch(player, patch) : player;
      }
    }
    players = nextPlayers;
  }

  let actionLog = base.actionLog;
  if (delta.actionLogReplace !== undefined) {
    actionLog = delta.actionLogReplace;
  } else if (delta.actionLogAppend && delta.actionLogAppend.length > 0) {
    actionLog = appendBounded(base.actionLog, delta.actionLogAppend, SNAPSHOT_ACTION_LOG_LIMIT);
  }

  let presentationEvents = base.presentationEvents;
  if (delta.presentationEventsReplace !== undefined) {
    presentationEvents = delta.presentationEventsReplace;
  } else if (delta.presentationEventsAppend && delta.presentationEventsAppend.length > 0) {
    presentationEvents = appendBounded(
      base.presentationEvents ?? [],
      delta.presentationEventsAppend,
      SNAPSHOT_PRESENTATION_EVENT_LIMIT
    );
  }

  const next: GameSnapshot = {
    ...base,
    seq: delta.seq,
    frameId: delta.frameId,
    serverNow: delta.serverNow,
    players,
    actionLog
  };
  if (presentationEvents !== undefined) {
    next.presentationEvents = presentationEvents;
  }

  if (delta.phase !== undefined) next.phase = delta.phase;
  if (delta.settings !== undefined) next.settings = delta.settings;
  if (delta.viewers !== undefined) next.viewers = delta.viewers;
  if (delta.direction !== undefined) next.direction = delta.direction;
  if (delta.roundNumber !== undefined) next.roundNumber = delta.roundNumber;
  if (delta.drawPileCount !== undefined) next.drawPileCount = delta.drawPileCount;

  if (delta.self !== undefined) {
    applyOptionalField(next, "self", delta.self);
  } else if (delta.selfHandPatch && next.self) {
    const hand = applyListPatch(
      next.self.hand,
      delta.selfHandPatch.remove,
      delta.selfHandPatch.add,
      (card) => card.id
    );
    const nextSelf: PrivatePlayerState = { ...next.self, hand };
    applyOptionalField(nextSelf, "drawnCardId", delta.selfHandPatch.drawnCardId);
    next.self = nextSelf;
  }
  applyOptionalField(next, "discardTop", delta.discardTop);
  applyOptionalField(next, "activeColor", delta.activeColor);
  applyOptionalField(next, "currentPlayerId", delta.currentPlayerId);
  applyOptionalField(next, "turnDeadline", delta.turnDeadline);
  applyOptionalField(next, "pendingChallenge", delta.pendingChallenge);
  applyOptionalField(next, "pendingStack", delta.pendingStack);
  applyOptionalField(next, "pendingBatchPlay", delta.pendingBatchPlay);
  applyOptionalField(next, "pendingChaos", delta.pendingChaos);
  applyOptionalField(next, "pendingHandSwap", delta.pendingHandSwap);
  applyOptionalField(next, "pendingDraw", delta.pendingDraw);
  applyOptionalField(next, "flipSide", delta.flipSide);
  applyOptionalField(next, "pendingFlip", delta.pendingFlip);
  applyOptionalField(next, "roundDeal", delta.roundDeal);
  applyOptionalField(next, "pauseReason", delta.pauseReason);
  applyOptionalField(next, "oneWindow", delta.oneWindow);
  applyOptionalField(next, "drawPileBack", delta.drawPileBack);
  applyOptionalField(next, "roundWinnerId", delta.roundWinnerId);
  applyOptionalField(next, "gameWinnerId", delta.gameWinnerId);
  applyOptionalField(next, "lastStandPlacements", delta.lastStandPlacements);
  applyOptionalField(next, "roundScore", delta.roundScore);

  return next;
}

interface PenaltyTable {
  players: ReadonlyArray<Pick<PublicPlayer, "id" | "seat" | "finishedRank">>;
  direction: Direction;
}

function neighbourId(fromId: string, step: number, table: PenaltyTable): string | null {
  const seated = table.players.filter((player) => !player.finishedRank).sort((a, b) => a.seat - b.seat);
  const from = seated.findIndex((player) => player.id === fromId);
  if (from < 0 || seated.length < 2) return null;
  return seated[(from + step + seated.length) % seated.length]?.id ?? null;
}

/**
 * Whether a draw card added by `fromId` would aim at the player who already
 * emptied their hand. That player has won the round, so no penalty may reach them.
 */
export function stackReachesWinner(fromId: string, stack: Pick<PendingStack, "roundWinnerId">, table: PenaltyTable): boolean {
  return stack.roundWinnerId !== undefined && neighbourId(fromId, table.direction, table) === stack.roundWinnerId;
}

/**
 * Who takes the pending penalty if `card` deflects it: a Skip hands it to the
 * next player, a Reverse returns it. Null means the card cannot deflect it.
 */
export function deflectTargetId(
  card: Pick<Card, "color" | "value">,
  stack: Pick<PendingStack, "targetPlayerId" | "roundWinnerId">,
  table: PenaltyTable & { activeColor?: Color | undefined }
): string | null {
  if ((card.value !== "skip" && card.value !== "reverse") || !card.color || card.color !== table.activeColor) {
    return null;
  }

  const receiverId = neighbourId(stack.targetPlayerId, card.value === "skip" ? table.direction : -table.direction, table);
  // Someone who already emptied their hand has won the round and draws nothing.
  return receiverId === stack.roundWinnerId ? null : receiverId;
}

export interface RoundResult {
  winnerId: string;
  score: number;
  gameWinnerId?: string;
}

export interface TurnContext {
  playerId: string;
  activeColor: Color;
  discardTop: Card;
  hand: Card[];
  playerCount: number;
}

export interface GameMode {
  id: ModeId;
  initialHandSize: number;
  buildDeck(playerCount: number, deckBoxes?: number, modeOptions?: Record<string, unknown>): Card[];
  isPlayable(card: Card, ctx: TurnContext): boolean;
  scoreHand(hand: Card[]): number;
  allowedOutOfTurnActions(ctx: TurnContext): ActionType[];
}

export const DEFAULT_ROOM_SETTINGS: RoomSettings = {
  modeId: "standard",
  maxPlayers: 10,
  turnTimeoutSec: 30,
  scoreTarget: 0,
  allowMidGameJoin: true,
  jumpInEnabled: false,
  stackingEnabled: false,
  deflectEnabled: false,
  teamsEnabled: false,
  challengeEnabled: true,
  callEnabled: true,
  batchEnabled: false,
  keyboardShortcutsEnabled: true,
  absentPlayerAction: "draw",
  autoPlayCallOne: false,
  deckBoxes: 1,
  modeOptions: {}
};
