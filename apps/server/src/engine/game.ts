import { randomBytes } from "node:crypto";
import type {
  Card,
  CardValue,
  ChaosEffectKind,
  ChaosSelectableCard,
  Color,
  DrawMode,
  DrawReason,
  GameLogEntry,
  GameMode,
  GamePhase,
  GameSnapshot,
  GameSnapshotDelta,
  HandSwapKind,
  LastStandPlacement,
  OneWindow,
  OpponentCardFace,
  OppositeHandPatch,
  PendingBatchPlay,
  PendingChaosPhase,
  PendingChaosState,
  PendingFlip,
  PendingDrawState,
  PendingHandSwapState,
  PauseReason,
  ParticipantRole,
  PendingChallenge,
  PendingStack,
  PlayerDelta,
  PresentationEvent,
  PresentationEventKind,
  PrivatePlayerState,
  PublicPlayer,
  PublicViewer,
  RoomSettings,
  RoomSettingsInput,
  RoundDealEvent,
  RoundDealState,
  RoundScoreBreakdown,
  SelfHandPatch,
  Team,
  VisibleCardFace
} from "@congcard/shared/protocol";
import {
  AVATARS,
  DEFAULT_ROOM_SETTINGS,
  LIGHT_COLORS,
  TEAM_PLAYER_COUNT,
  deflectTargetId,
  isActiveChaosSpecialValue,
  isAnyChaosSpecialValue,
  isBatchableValue,
  isEffectBlocking,
  isNukeBlockedCard,
  isNukeCountdownActive,
  needsDeclaredColor,
  stackDrawAmount,
  stackReachesWinner,
  type FlipSide
} from "@congcard/shared/protocol";
import { mergeRoomSettings } from "@congcard/shared/schemas";
import { standardMode, shuffleCards, buildSingleDeck } from "./modes/standard.js";
import { applyFlipSide, buildFlipDeckBox, flipColors, flipMode, oppositeCardFace, publicCard, visibleCardFace } from "./modes/flip.js";
import { chaosMode, isChaosSpecialValue } from "./modes/chaos.js";
import { zeroSevenMode } from "./modes/zeroSeven.js";

// Network-delay buffer so the One/Catch window opens AFTER every player has had
// a fair chance to receive the snapshot. The delay is calculated dynamically from
// the highest ping among active players (see updateOneWindowAfterPlay). These
// constants anchor the floor and the steady-state window length.
const MIN_ONE_DELAY_MS = 200;
const ONE_DELAY_EXTRA_MS = 150;
// A single inflated ping report (e.g. a probe that queued behind a snapshot
// burst) must not stretch the whole table's animation scheduling; leads only
// ever count up to this much of a player's reported ping.
const PING_LEAD_CAP_MS = 400;
const ONE_CALL_WINDOW_MS = 4000;
// One and Catch are judged by when a player acted, not by when the packet
// arrived. A claim waits until any earlier action still on the wire is in.
const ONE_CALL_MIN_SETTLE_MS = 100;
const ONE_CLAIM_JITTER_MS = 40;
const BOT_NAMES = ["Ayu", "Bima", "Citra", "Dewa", "Eka", "Fajar", "Gita", "Hana", "Indra", "Joko"];
const BOT_CHOICE_MS = 1_400;
// Bots leave people room to react first: the window itself lasts four seconds.
const BOT_CALL_DELAY_MS = [1_100, 2_600] as const;
const BOT_CATCH_DELAY_MS = [2_200, 3_600] as const;
const BOT_CATCH_CHANCE = 0.55;
const AUTO_ACTION_DELAY_MS = 1400;
const RESUME_TOKEN_BYTES = 24;
const BATCH_SYNC_MIN_LEAD_MS = 350;
const BATCH_SYNC_MAX_LEAD_MS = 1500;
const BATCH_SYNC_EXTRA_MS = 200;
const BATCH_MAX_START_SPAN_MS = 1800;
const BATCH_MAX_CARD_INTERVAL_MS = 180;
const BATCH_MIN_CARD_INTERVAL_MS = 40;
const BATCH_FLIGHT_DURATION_MS = 800;
const DEAL_INACTIVITY_MS = 30_000;
const DEAL_SYNC_MIN_LEAD_MS = 200;
const DEAL_SYNC_EXTRA_MS = 100;
const DEAL_FLIGHT_DURATION_MS = 360;
const SHUFFLE_DURATION_MS = 1_800;
const OPENING_DURATION_MS = 900;
const AUTO_DEAL_MIN_DURATION_MS = 3_000;
const AUTO_DEAL_MAX_DURATION_MS = 6_000;
const AUTO_DEAL_BASE_INTERVAL_MS = 100;
const FLIP_SYNC_MIN_LEAD_MS = 350;
const FLIP_SYNC_EXTRA_MS = 180;
const FLIP_STEP_MS = 650;
const FLIP_SETTLE_MS = 520;
const DRAW_REVEAL_DURATION_MS = 260;
const DRAW_REVEAL_FACE_AT_MS = 80;
const DRAW_NEXT_GAP_MS = 40;
const DRAW_SYNC_EXTRA_MS = 80;
const DRAW_FINAL_SETTLE_MS = 700;
const PRESENTATION_EVENT_HISTORY = 32;
const CHAOS_CHOICE_MS = 8_000;
const HAND_SWAP_MOVE_MS = 1_400;
const CHAOS_FLASHBANG_SEQUENCE_MS = 4_800;
const CHAOS_THROWUP_MIN_MS = 1_900;
const CHAOS_THROWUP_BASE_MS = 1_100;
const CHAOS_THROWUP_CARD_MS = 90;
const CHAOS_STEAL_OPENING_MS = 3_550;
const CHAOS_STEAL_TARGET_OPENING_MS = 850;
const CHAOS_STEAL_EXECUTE_MS = 3_400;
const CHAOS_FAVOR_OPENING_MS = 2_250;
const CHAOS_FAVOR_TARGET_OPENING_MS = 2_100;
const CHAOS_FAVOR_EXECUTE_MS = 2_150;
const CHAOS_PEEK_OPENING_MS = 650;
const CHAOS_REVEAL_MS = 4_800;
const CHAOS_TIMESKIP_OPENING_MS = 4_900;
const CHAOS_TIMESKIP_STEP_MS = 1_000;
const CHAOS_BUST_PRESENTATION_MS = 4_800;
const CHAOS_NUKE_OPENING_MS = 3_200;
const NUKE_COUNTDOWN_MS = 40_000;
const CHAOS_NUKE_DETONATION_MS = 2_800;

export interface PlayerState extends Omit<PublicPlayer, "finishedRank" | "chaosBusted"> {
  finishedRank?: number | undefined;
  chaosBusted?: boolean | undefined;
  hand: Card[];
  drawnCardId?: string | undefined;
  resumeToken: string;
}

export type ViewerState = PublicViewer;

interface PendingBatchPlayInternal extends PendingBatchPlay {
  handBefore: Card[];
  activeColorBefore: Color;
}

interface PendingChaosInternal extends Omit<PendingChaosState, "selectableCards" | "revealedHands" | "affectedCards" | "collectedCards"> {
  affectedCards?: Card[];
  collectedCards?: Card[];
  playedCards?: Card[];
  autoTargetIds?: string[];
  autoIndex?: number;
  nextAutoAt?: number;
}

interface DealQueueInternal {
  cards: Card[];
  targetPlayerIds: string[];
  nextIndex: number;
}

type DrawContinuation =
  | { type: "normal"; automated: boolean }
  | { type: "finishChaos"; actorId: string; advance: boolean }
  | { type: "setDeadline"; offenderId?: string; preserveOneState?: boolean }
  | { type: "finishWinner"; winnerId: string };

interface PendingDrawInternal {
  playerId: string;
  reason: DrawReason;
  mode: DrawMode;
  drawnCount: number;
  remainingCount?: number;
  totalCount?: number;
  targetColor?: Color;
  requiredMatches?: number;
  matchesFound: number;
  revealedCards: Card[];
  deadline?: number;
  settlesAt?: number;
  reveal?: {
    id: number;
    index: number;
    startsAt: number;
    revealsAt: number;
    resolvesAt: number;
    card: Card;
  };
  continuation: DrawContinuation;
}

// Whether a Wild Draw was a bluff stays on the server until the challenge is answered.
type PendingChallengeInternal = PendingChallenge & { guilty: boolean };
type PendingStackInternal = PendingStack & { guilty?: boolean };

export interface GameStateInternal {
  code: string;
  phase: GamePhase;
  settings: RoomSettings;
  /** Seat limit to restore when teams are switched off again. */
  maxPlayersBeforeTeams?: number | undefined;
  players: PlayerState[];
  viewers: ViewerState[];
  drawPile: Card[];
  discardPile: Card[];
  activeColor?: Color | undefined;
  direction: 1 | -1;
  currentSeat: number;
  turnDeadline?: number | undefined;
  pendingChallenge?: PendingChallengeInternal | undefined;
  pendingStack?: PendingStackInternal | undefined;
  pendingBatchPlay?: PendingBatchPlayInternal | undefined;
  pendingChaos?: PendingChaosInternal | undefined;
  pendingHandSwap?: PendingHandSwapState | undefined;
  pendingDraw?: PendingDrawInternal | undefined;
  flipSide?: FlipSide | undefined;
  pendingFlip?: PendingFlip | undefined;
  roundDeal?: RoundDealState | undefined;
  dealQueue?: DealQueueInternal | undefined;
  pauseReason?: PauseReason | undefined;
  oneWindow?: { playerId: string; opensAt: number; deadline: number } | undefined;
  pendingOneCall?: { playerId: string; effectiveAt: number; resolvesAt: number } | undefined;
  pendingOneCatch?: { catcherId: string; targetId: string; effectiveAt: number; resolvesAt: number } | undefined;
  /** What a bot will do in the current One window; never part of a snapshot. */
  botOnePlan?: { botId: string; kind: "call" | "catch"; at: number } | undefined;
  roundNumber: number;
  seq: number;
  actionLog: GameLogEntry[];
  presentationEvents: PresentationEvent[];
  presentationEventSeq: number;
  roundWinnerId?: string | undefined;
  gameWinnerId?: string | undefined;
  lastStandPlacements?: LastStandPlacement[] | undefined;
  /** Per-round scoring breakdown shown on the round-end overlay (points modes only). */
  roundScore?: RoundScoreBreakdown | undefined;
  /** Timestamp when we first decided an auto-play was needed; cleared after the move fires. */
  autoPlayPendingAt?: number | undefined;
  dealEventSeq: number;
  flipEventSeq: number;
  drawEventSeq: number;
}

export class GameError extends Error {
  constructor(
    public readonly code: string,
    message: string
  ) {
    super(message);
  }
}

export function createGame(code: string, settings?: RoomSettingsInput): GameStateInternal {
  // Pre-initialize all optional slots so JSC/V8 keep GameStateInternal in a
  // single monomorphic fast structure instead of transitioning to dictionary mode.
  return {
    code,
    phase: "lobby",
    settings: mergeRoomSettings(settings),
    maxPlayersBeforeTeams: undefined,
    players: [],
    viewers: [],
    drawPile: [],
    discardPile: [],
    activeColor: undefined,
    direction: 1,
    currentSeat: 0,
    turnDeadline: undefined,
    pendingChallenge: undefined,
    pendingStack: undefined,
    pendingBatchPlay: undefined,
    pendingChaos: undefined,
    pendingHandSwap: undefined,
    pendingDraw: undefined,
    flipSide: undefined,
    pendingFlip: undefined,
    roundDeal: undefined,
    dealQueue: undefined,
    pauseReason: undefined,
    oneWindow: undefined,
    pendingOneCall: undefined,
    pendingOneCatch: undefined,
    botOnePlan: undefined,
    roundNumber: 0,
    seq: 0,
    actionLog: [],
    presentationEvents: [],
    presentationEventSeq: 0,
    roundWinnerId: undefined,
    gameWinnerId: undefined,
    lastStandPlacements: undefined,
    roundScore: undefined,
    autoPlayPendingAt: undefined,
    dealEventSeq: 0,
    flipEventSeq: 0,
    drawEventSeq: 0
  };
}

export function getMode(settings: RoomSettings): GameMode {
  if (settings.modeId === "flip") return flipMode;
  if (settings.modeId === "chaos") return chaosMode;
  if (settings.modeId === "zeroSeven") return zeroSevenMode;
  return standardMode;
}

export function addPlayer(
  state: GameStateInternal,
  id: string,
  nickname: string,
  avatarId: string,
  resumeToken?: string
): ParticipantRole {
  const existing = state.players.find((player) => player.id === id);
  if (existing) {
    connectPlayer(state, existing);
    return "player";
  }

  const existingViewer = state.viewers.find((viewer) => viewer.id === id);
  if (existingViewer) {
    existingViewer.connected = true;
    existingViewer.nickname = nickname;
    existingViewer.avatarId = avatarId;
    pushLog(state, "room", `${existingViewer.nickname} reconnected as ${viewerRoleLabel(existingViewer.role)}.`);
    return existingViewer.role;
  }

  const resumable = resumeToken ? state.players.find((player) => player.resumeToken === resumeToken) : undefined;
  if (resumable) {
    rebindPlayerSession(state, resumable.id, id);
    resumable.nickname = nickname;
    resumable.avatarId = avatarId;
    connectPlayer(state, resumable);
    return "player";
  }

  if (state.phase === "lobby") {
    cleanupDisconnectedParticipants(state);
  }

  if (state.phase !== "lobby") {
    const role = state.phase === "gameEnd" || !state.settings.allowMidGameJoin ? "spectator" : "waiting";
    state.viewers.push({
      id,
      nickname,
      avatarId,
      connected: true,
      role
    });
    pushLog(state, "room", `${nickname} joined as ${viewerRoleLabel(role)}.`);
    return role;
  }

  if (state.players.length >= state.settings.maxPlayers && !dropLastBot(state)) {
    throw new GameError("room_full", "This room is full.");
  }

  const seat = nextOpenSeat(state);
  state.players.push({
    id,
    nickname,
    avatarId,
    seat,
    cardCount: 0,
    score: 0,
    connected: true,
    away: false,
    isHost: !state.players.some((player) => player.isHost),
    ready: false,
    calledOne: false,
    autoPlay: false,
    missedDisconnectedTurns: 0,
    finishedRank: undefined,
    chaosBusted: undefined,
    ping: 0,
    ...(state.settings.teamsEnabled ? { team: smallerTeam(state.players) } : {}),
    hand: [],
    drawnCardId: undefined,
    resumeToken: createResumeToken(state)
  });
  state.players.sort((a, b) => a.seat - b.seat);
  syncDeckBoxMinimum(state);
  pushLog(state, "room", `${nickname} joined the room.`);
  return "player";
}

/** Seats a bot in the lobby. It takes its turns through the same automation as an absent player. */
export function addBot(state: GameStateInternal, hostId: string): void {
  const host = findPlayer(state, hostId);
  ensurePlayerInteractive(host);
  if (!host.isHost) {
    throw new GameError("not_host", "Only the host can add bots.");
  }
  if (state.phase !== "lobby") {
    throw new GameError("settings_locked", "Bots can only join in the lobby.");
  }
  if (state.players.length >= state.settings.maxPlayers) {
    throw new GameError("room_full", "This room is full.");
  }

  const taken = new Set(state.players.map((player) => player.nickname));
  const names = BOT_NAMES.map((name) => `Bot ${name}`);
  const nickname = names.find((name) => !taken.has(name)) ?? names[0]!;
  const usedAvatars = new Set(state.players.map((player) => player.avatarId));
  const freeAvatars = AVATARS.filter((avatar) => !usedAvatars.has(avatar));
  state.players.push({
    id: `bot-${randomBytes(8).toString("hex")}`,
    nickname,
    avatarId: freeAvatars[Math.floor(Math.random() * freeAvatars.length)] ?? AVATARS[0],
    seat: nextOpenSeat(state),
    cardCount: 0,
    score: 0,
    connected: true,
    away: false,
    isHost: false,
    ready: true,
    calledOne: false,
    autoPlay: false,
    missedDisconnectedTurns: 0,
    finishedRank: undefined,
    chaosBusted: undefined,
    ping: 0,
    isBot: true,
    ...(state.settings.teamsEnabled ? { team: smallerTeam(state.players) } : {}),
    hand: [],
    drawnCardId: undefined,
    resumeToken: createResumeToken(state)
  });
  state.players.sort((a, b) => a.seat - b.seat);
  syncDeckBoxMinimum(state);
  pushLog(state, "room", `${nickname} joined the room.`);
}

/** Bots only fill seats, so a person who wants in takes one over. */
function dropLastBot(state: GameStateInternal): boolean {
  const bot = state.players.filter((player) => player.isBot).at(-1);
  if (!bot) return false;
  state.players = state.players.filter((player) => player !== bot);
  pushLog(state, "room", `${bot.nickname} left the room.`);
  return true;
}

export function setPlayerConnected(state: GameStateInternal, id: string, connected: boolean): void {
  const viewer = state.viewers.find((item) => item.id === id);
  if (viewer) {
    viewer.connected = connected;
    pushLog(state, "room", `${viewer.nickname} ${connected ? "reconnected" : "disconnected"}.`);
    return;
  }

  const player = findPlayer(state, id);
  if (!connected) {
    player.connected = false;
    player.away = false;
    player.ready = false;
    player.missedDisconnectedTurns = 0;
    syncAbsentAutomation(state, player);
    pushLog(state, "room", `${player.nickname} disconnected.`);
    syncPauseState(state);
    syncRoundDealer(state);
  } else {
    connectPlayer(state, player);
  }
}

export function setPlayerAway(state: GameStateInternal, id: string, away: boolean): void {
  const player = findPlayer(state, id);
  if (!player.connected) {
    throw new GameError("player_disconnected", "You must be connected to change away status.");
  }

  if (player.away === away) {
    return;
  }

  player.away = away;
  player.ready = away ? false : player.ready;
  player.missedDisconnectedTurns = 0;
  syncAbsentAutomation(state, player);
  pushLog(state, "room", away ? `${player.nickname} is away.` : `${player.nickname} returned to the table.`);
  syncPauseState(state);
  syncRoundDealer(state);
}

export function removePlayer(state: GameStateInternal, id: string): void {
  const viewer = state.viewers.find((item) => item.id === id);
  if (viewer) {
    state.viewers = state.viewers.filter((item) => item.id !== id);
    pushLog(state, "room", `${viewer.nickname} left the room.`);
    return;
  }

  const player = findPlayer(state, id);
  if (state.phase === "lobby") {
    state.players = state.players.filter((item) => item.id !== id);
  } else {
    player.connected = false;
    player.away = false;
    player.ready = false;
    syncAbsentAutomation(state, player);
    syncPauseState(state);
  }

  pushLog(state, "room", `${player.nickname} left the room.`);
  assignHost(state);
  syncRoundDealer(state);
}

export function setReady(state: GameStateInternal, id: string, ready: boolean): void {
  const player = findPlayer(state, id);
  ensurePlayerInteractive(player);
  if (state.phase !== "lobby") {
    throw new GameError("ready_locked", "Ready status can only change in the lobby.");
  }
  player.ready = ready;
  pushLog(state, "room", `${player.nickname} is ${ready ? "ready" : "not ready"}.`);
}

export function setTeam(state: GameStateInternal, id: string, team: Team): void {
  const player = findPlayer(state, id);
  ensurePlayerInteractive(player);
  if (state.phase !== "lobby") {
    throw new GameError("settings_locked", "Teams are locked after the game starts.");
  }
  if (!state.settings.teamsEnabled) {
    throw new GameError("teams_disabled", "Teams are disabled for this room.");
  }

  player.team = team;
}

export function updateSettings(state: GameStateInternal, id: string, input: RoomSettingsInput): void {
  const player = findPlayer(state, id);
  ensurePlayerInteractive(player);
  if (!player.isHost) {
    throw new GameError("not_host", "Only the host can change room settings.");
  }

  const leavesTeams =
    state.phase === "roundEnd" && state.settings.teamsEnabled && input.teamsEnabled === false && Object.keys(input).length === 1;
  if (state.phase !== "lobby" && !leavesTeams) {
    throw new GameError("settings_locked", "Room settings are locked after the game starts.");
  }

  const nextModeId = input.modeId ?? state.settings.modeId;
  const nextScoreTarget = input.scoreTarget ?? state.settings.scoreTarget;
  const callDefault =
    (input.modeId !== undefined || input.scoreTarget !== undefined) && input.callEnabled === undefined
      ? { callEnabled: nextModeId !== "chaos" && nextScoreTarget !== "lastStand" }
      : {};
  const deckBoxDefault =
    input.modeId !== undefined && input.deckBoxes === undefined
      ? { deckBoxes: Math.max(state.settings.deckBoxes, requiredDeckBoxes(state.players.length, nextModeId)) }
      : {};
  const nextSettings = mergeRoomSettings({ ...state.settings, ...callDefault, ...deckBoxDefault, ...input });
  if (nextSettings.teamsEnabled && !state.settings.teamsEnabled) {
    state.maxPlayersBeforeTeams = state.settings.maxPlayers;
  } else if (!nextSettings.teamsEnabled && state.settings.teamsEnabled && input.maxPlayers === undefined) {
    nextSettings.maxPlayers = state.maxPlayersBeforeTeams ?? DEFAULT_ROOM_SETTINGS.maxPlayers;
  }
  if (nextSettings.maxPlayers < state.players.length) {
    throw new GameError("max_players_too_low", "Max players cannot be lower than the current room size.");
  }

  if (nextSettings.deckBoxes < requiredDeckBoxes(state.players.length, nextSettings.modeId)) {
    throw new GameError("deck_boxes_too_low", "Deck boxes cannot be lower than the room minimum.");
  }

  const teamsToggled = nextSettings.teamsEnabled !== state.settings.teamsEnabled;
  state.settings = nextSettings;
  if (teamsToggled) {
    assignLobbyTeams(state);
  }
  for (const item of state.players) {
    syncAbsentAutomation(state, item);
  }
  pushLog(state, "room", "Room settings were updated.");
}

export function kickPlayer(state: GameStateInternal, hostId: string, targetId: string): void {
  const host = findPlayer(state, hostId);
  ensurePlayerInteractive(host);
  if (!host.isHost) {
    throw new GameError("not_host", "Only the host can kick players.");
  }

  if (hostId === targetId) {
    throw new GameError("invalid_kick", "The host cannot kick themselves.");
  }

  if (state.settings.teamsEnabled && (state.phase === "dealing" || state.phase === "playing")) {
    throw new GameError("kick_locked_teams", "Players cannot be kicked while a team round is running.");
  }

  if (state.phase === "dealing") {
    throw new GameError("round_setup_active", "Players cannot be kicked while cards are being dealt.");
  }

  const target = findPlayer(state, targetId);

  if (state.phase === "playing") {
    if (state.pendingDraw) {
      throw new GameError("draw_in_progress", "Wait for the current draw reveal to finish.");
    }
    // A player who went out waits behind the penalty; losing it must not cost them the win.
    let waitingWinnerId: string | undefined;
    if (
      state.pendingChallenge &&
      (state.pendingChallenge.offenderId === targetId || state.pendingChallenge.challengerId === targetId)
    ) {
      waitingWinnerId = state.pendingChallenge.offenderId;
      state.pendingChallenge = undefined;
    }

    if (state.oneWindow?.playerId === targetId) {
      state.oneWindow = undefined;
    }

    if (state.pendingOneCall?.playerId === targetId) {
      state.pendingOneCall = undefined;
    }
    if (state.pendingOneCatch?.targetId === targetId || state.pendingOneCatch?.catcherId === targetId) {
      state.pendingOneCatch = undefined;
    }

    if (
      state.pendingStack?.targetPlayerId === targetId ||
      state.pendingStack?.roundWinnerId === targetId ||
      state.pendingStack?.offenderId === targetId
    ) {
      waitingWinnerId = state.pendingStack.roundWinnerId ?? waitingWinnerId;
      state.pendingStack = undefined;
    }

    if (state.pendingBatchPlay?.playerId === targetId) {
      state.pendingBatchPlay = undefined;
    }

    let chaosCleared = false;
    let chaosActorSeat: number | undefined;
    if (
      state.pendingChaos?.actorId === targetId ||
      state.pendingChaos?.targetId === targetId ||
      state.pendingChaos?.chooserId === targetId ||
      state.pendingChaos?.punishedPlayerId === targetId
    ) {
      if (state.pendingChaos.actorId !== targetId) {
        chaosActorSeat = findPlayer(state, state.pendingChaos.actorId).seat;
      }
      state.pendingChaos = undefined;
      chaosCleared = true;
    } else if (state.pendingChaos) {
      if (state.pendingChaos.eligibleTargetIds) {
        state.pendingChaos.eligibleTargetIds = state.pendingChaos.eligibleTargetIds.filter((id) => id !== targetId);
      }
      if (state.pendingChaos.autoTargetIds) {
        state.pendingChaos.autoTargetIds = state.pendingChaos.autoTargetIds.filter((id) => id !== targetId);
      }
    }

    const handSwap = state.pendingHandSwap;
    if (handSwap?.actorId === targetId || handSwap?.targetId === targetId) {
      state.pendingHandSwap = undefined;
    } else if (handSwap?.eligibleTargetIds) {
      handSwap.eligibleTargetIds = handSwap.eligibleTargetIds.filter((id) => id !== targetId);
    }

    // Resolve the next seat while the target still exists, then fold their
    // cards back into the draw pile so the deck never silently shrinks.
    const wasCurrent = state.currentSeat === target.seat;
    const nextSeat = wasCurrent ? seatAfter(state, target.seat) : state.currentSeat;
    state.players = state.players.filter((player) => player.id !== targetId);
    state.drawPile = shuffleCards([...state.drawPile, ...target.hand]);
    state.currentSeat = chaosActorSeat ?? nextSeat;
    if (wasCurrent) {
      setTurnDeadline(state);
    } else if (chaosCleared && !state.turnDeadline) {
      // The chaos effect had cleared the turn deadline when it started; with
      // the effect gone the current player needs a live timeout again.
      setTurnDeadline(state);
    }

    pushLog(state, "room", `${target.nickname} was kicked from the room.`);

    if (handSwap && handSwap.actorId !== targetId) {
      settleHandSwapAfterKick(state, findPlayer(state, handSwap.actorId));
    }

    const waitingWinner = state.players.find((player) => player.id === waitingWinnerId);
    if (waitingWinner && !waitingWinner.finishedRank && waitingWinner.hand.length === 0) {
      finishPlayerOrCompleteRound(state, waitingWinner.id);
      return;
    }

    const [remaining, ...others] = activePlayers(state);
    if (remaining && others.length === 0) {
      if (isLastStand(state)) {
        state.roundWinnerId ??= remaining.id;
        // Nobody is left to answer or to turn the deck for.
        state.pendingChallenge = undefined;
        state.pendingStack = undefined;
        state.pendingFlip = undefined;
        maybeCompleteLastStandRound(state);
      } else {
        completeRound(state, remaining.id);
      }
    }
    syncPauseState(state);

    return;
  }

  state.players = state.players.filter((player) => player.id !== targetId);
  pushLog(state, "room", `${target.nickname} was kicked from the room.`);
}

export function startRound(state: GameStateInternal): void {
  if (state.phase === "dealing" || state.phase === "playing") {
    throw new GameError("game_in_progress", "This round is already in progress.");
  }

  if (state.phase === "gameEnd") {
    throw new GameError("game_finished", "This game has already ended.");
  }

  const mode = getMode(state.settings);
  const previousPlacements = state.lastStandPlacements ? [...state.lastStandPlacements] : undefined;

  if (state.settings.teamsEnabled) {
    ensureTeamsReady(state);
  }

  cleanupDisconnectedParticipants(state);

  if (state.phase === "roundEnd") {
    promoteWaitingPlayers(state);
  }

  let activePlayers = sortedPlayers(state);
  if (state.phase === "lobby") {
    activePlayers = activePlayers.filter((player) => player.connected);

    if (activePlayers.some((player) => !player.ready && !player.isHost)) {
      throw new GameError("players_not_ready", "All non-host players must be ready.");
    }

    if (activePlayers.length !== state.players.length) {
      state.players = activePlayers;
      assignHost(state);
      pushLog(state, "room", "Disconnected lobby players were removed before the round started.");
    }
  }

  if (activePlayers.length < 2) {
    throw new GameError("not_enough_players", "At least two player seats are required.");
  }

  if (state.settings.teamsEnabled) {
    reseatTeams(state);
    activePlayers = sortedPlayers(state);
  }

  state.phase = "dealing";
  state.direction = 1;
  if (state.settings.modeId === "flip") {
    state.flipSide = "light";
  } else {
    state.flipSide = undefined;
  }
  syncDeckBoxMinimum(state);
  state.drawPile = mode.buildDeck(activePlayers.length, state.settings.deckBoxes, state.settings.modeOptions);
  state.discardPile = [];
  state.pendingChallenge = undefined;
  state.pendingStack = undefined;
  state.pendingBatchPlay = undefined;
  state.pendingChaos = undefined;
  state.pendingHandSwap = undefined;
  state.pendingDraw = undefined;
  state.pendingFlip = undefined;
  state.roundDeal = undefined;
  state.dealQueue = undefined;
  state.pauseReason = undefined;
  state.oneWindow = undefined;
  state.pendingOneCall = undefined;
  state.pendingOneCatch = undefined;
  state.roundWinnerId = undefined;
  state.gameWinnerId = undefined;
  state.lastStandPlacements = undefined;
  state.roundScore = undefined;
  state.roundNumber += 1;

  for (const player of state.players) {
    player.hand = [];
    player.cardCount = 0;
    player.calledOne = false;
    player.ready = false;
    player.drawnCardId = undefined;
    player.finishedRank = undefined;
    player.chaosBusted = undefined;
  }

  const host = activePlayers.find((player) => player.isHost) ?? activePlayers[0]!;
  const previousWinnerId = previousPlacements?.find((placement) => placement.rank === 1)?.playerId;
  const previousLoserId = previousPlacements?.find((placement) => placement.isLoser)?.playerId;
  const firstPlayer = previousPlacements
    ? activePlayers.find((player) => player.id === previousWinnerId) ?? activePlayers[0]!
    : host;
  const preferredDealer = activePlayers.find((player) => player.id === previousLoserId) ?? host;
  const dealer = canDeal(preferredDealer)
    ? preferredDealer
    : activePlayers.find((player) => player.isHost && canDeal(player)) ?? activePlayers.find(canDeal);

  state.currentSeat = firstPlayer.seat;
  state.roundDeal = {
    ...(isLastStand(state) && dealer ? { dealerPlayerId: dealer.id } : {}),
    firstPlayerId: firstPlayer.id,
    stage: isLastStand(state) ? "shuffleChoice" : "auto",
    cardsPerPlayer: mode.initialHandSize,
    readyPlayerCount: 0,
    totalPlayerCount: activePlayers.length,
    ...(isLastStand(state) ? { inactivityDeadline: Date.now() + DEAL_INACTIVITY_MS } : {})
  };

  pushLog(state, "deal", `Round ${state.roundNumber} dealing started.`);
  if (!isLastStand(state)) {
    scheduleAutoDeal(state);
  }
}

export function reshuffleRoundDeck(state: GameStateInternal, playerId: string): void {
  const deal = ensureRoundDealer(state, playerId);
  if (deal.stage !== "shuffleChoice" || deal.event || state.players.some((player) => player.hand.length > 0)) {
    throw new GameError("shuffle_unavailable", "The deck can only be reshuffled before dealing starts.");
  }

  const startsAt = Date.now() + dealSyncLead(state);
  deal.event = {
    id: nextDealEventId(state),
    kind: "shuffle",
    playerId,
    startsAt,
    resolvesAt: startsAt + SHUFFLE_DURATION_MS
  };
  delete deal.inactivityDeadline;
  emitPresentation(state, {
    kind: "shuffle",
    actorId: playerId,
    startsAt,
    resolvesAt: deal.event.resolvesAt
  });
}

export function beginManualDeal(state: GameStateInternal, playerId: string): void {
  const deal = ensureRoundDealer(state, playerId);
  if (deal.stage !== "shuffleChoice" || deal.event) {
    throw new GameError("deal_unavailable", "Manual dealing cannot begin right now.");
  }

  deal.stage = "manual";
  deal.inactivityDeadline = Date.now() + DEAL_INACTIVITY_MS;
  pushLog(state, "deal", `${findPlayer(state, playerId).nickname} began dealing.`);
}

export function dealRoundCard(state: GameStateInternal, playerId: string, targetPlayerId: string): void {
  const deal = ensureRoundDealer(state, playerId);
  if (deal.stage !== "manual" || deal.event || state.dealQueue) {
    throw new GameError("deal_unavailable", "Wait for the current card to land.");
  }

  const target = findPlayer(state, targetPlayerId);
  if (target.hand.length >= deal.cardsPerPlayer) {
    throw new GameError("hand_ready", "That player already has enough cards.");
  }

  scheduleDealSequence(state, [target.id], false);
}

export function autoDealRound(state: GameStateInternal, playerId?: string): void {
  const deal = ensureDealing(state);
  if (playerId !== undefined) {
    ensureRoundDealer(state, playerId);
  }
  if (deal.event || state.dealQueue) {
    throw new GameError("deal_unavailable", "Wait for the current setup animation to finish.");
  }
  if (playerId !== undefined && deal.stage !== "manual") {
    throw new GameError("deal_unavailable", "Choose Deal Cards before using Auto Deal.");
  }

  scheduleAutoDeal(state);
}

export function resolveRoundDeal(state: GameStateInternal): boolean {
  if (state.phase !== "dealing" || !state.roundDeal) {
    return false;
  }

  let changed = syncRoundDealer(state);
  const deal = state.roundDeal;
  const now = Date.now();

  if (!deal.event && deal.inactivityDeadline && now >= deal.inactivityDeadline) {
    scheduleAutoDeal(state);
    return true;
  }

  const event = deal.event;
  if (!event) {
    return changed;
  }

  if (event.kind === "shuffle") {
    if (now < event.resolvesAt) {
      return changed;
    }
    state.drawPile = shuffleCards(state.drawPile);
    delete deal.event;
    deal.inactivityDeadline = now + DEAL_INACTIVITY_MS;
    pushLog(state, "deal", `${findPlayer(state, event.playerId).nickname} reshuffled the deck.`);
    return true;
  }

  if (event.kind === "deal") {
    const queue = state.dealQueue;
    if (!queue) {
      delete deal.event;
      return true;
    }

    while (queue.nextIndex < queue.cards.length) {
      const landingAt = event.startsAt + queue.nextIndex * event.cardIntervalMs + DEAL_FLIGHT_DURATION_MS;
      if (now < landingAt) {
        break;
      }

      const target = findPlayer(state, queue.targetPlayerIds[queue.nextIndex]!);
      target.hand.push(queue.cards[queue.nextIndex]!);
      target.cardCount = target.hand.length;
      target.ready = target.hand.length >= deal.cardsPerPlayer;
      queue.nextIndex += 1;
      changed = true;
    }

    if (changed) {
      syncDealProgress(state);
    }

    if (queue.nextIndex < queue.cards.length || now < event.resolvesAt) {
      return changed;
    }

    state.dealQueue = undefined;
    delete deal.event;
    syncDealProgress(state);
    if (deal.readyPlayerCount === deal.totalPlayerCount) {
      scheduleOpeningCard(state);
    } else if (deal.stage === "auto") {
      scheduleAutoDeal(state);
    } else {
      deal.inactivityDeadline = now + DEAL_INACTIVITY_MS;
    }
    return true;
  }

  if (now < event.resolvesAt) {
    return changed;
  }

  state.discardPile.push(event.card);
  state.activeColor = event.card.color ?? randomColor(state);
  const starter = state.players.find((player) => player.id === deal.firstPlayerId) ?? sortedPlayers(state)[0]!;
  state.currentSeat = starter.seat;
  state.roundDeal = undefined;
  state.dealQueue = undefined;
  state.phase = "playing";
  applyOpeningCard(state, event.card);
  if (!state.pendingDraw && !state.pendingFlip) setTurnDeadline(state);
  pushLog(state, "round", `Round ${state.roundNumber} started.`);
  return true;
}

export function playCard(
  state: GameStateInternal,
  playerId: string,
  cardId: string,
  declaredColor?: Color,
  automated = false
): void {
  ensurePlaying(state);
  ensureNoPendingOneCall(state);
  ensureNoPendingBatchPlay(state);
  ensureNoBlockingEffect(state);
  ensureNotPaused(state);
  const mode = getMode(state.settings);
  const current = currentPlayer(state);
  const player = current.id === playerId ? current : findPlayer(state, playerId);
  const actingOutOfTurn = current.id !== playerId;
  if (!automated) {
    ensurePlayerInteractive(player);
  }
  const jumpingIn = actingOutOfTurn && canJumpIn(state, player, cardId);
  const jumpingIntoStack = Boolean(jumpingIn && state.pendingStack);

  if (actingOutOfTurn && !jumpingIn) {
    throw new GameError("not_your_turn", "It is not your turn.");
  }

  ensurePlayerInRound(player);

  if (player.drawnCardId && player.drawnCardId !== cardId) {
    throw new GameError("drawn_card_only", "You can only play the card you just drew.");
  }

  const cardIndex = player.hand.findIndex((card) => card.id === cardId);
  if (cardIndex < 0) {
    throw new GameError("card_not_found", "That card is not in your hand.");
  }

  const card = player.hand[cardIndex]!;
  // Any other card brings its own color, or leaves the color open.
  const chosenColor = needsDeclaredColor(card) ? declaredColor : undefined;
  const activeColor = state.activeColor;
  const discardTop = topDiscard(state);
  const wildcardColorOpen = isAnyColorOpen(state, discardTop);
  if (!activeColor && !wildcardColorOpen) {
    throw new GameError("missing_color", "The active color is missing.");
  }

  const handBefore = card.value === "wild3" || card.value === "wild4" ? [...player.hand] : player.hand;
  const stacking = jumpingIntoStack ? undefined : state.pendingStack;
  const answersStack = Boolean(stacking && stacking.targetPlayerId === player.id && canAnswerStack(state, card, stacking));
  const challengeStackResponse = Boolean(state.pendingChallenge && stacking?.challengeable && answersStack);
  if (state.pendingChallenge && !challengeStackResponse) {
    throw new GameError("pending_challenge", "Resolve the Wild Draw Four challenge first.");
  }

  if (stacking) {
    if (!answersStack) {
      throw new GameError("invalid_card", "That card cannot answer the pending draw penalty.");
    }
  } else if (!mode.isPlayable(card, { playerId, activeColor: activeColor ?? "red", discardTop, hand: player.hand, playerCount: activePlayerCount(state) })) {
    throw new GameError("invalid_card", "That card cannot be played now.");
  }

  if (needsDeclaredColor(card) && !chosenColor) {
    throw new GameError("color_required", "Choose a color for this Wild card.");
  }
  if (isNukeCountdownActive(state) && isNukeBlockedCard(card)) {
    throw new GameError("nuke_blocked_card", "Wild and Chaos cards are blocked during the Nuke countdown.");
  }
  if (chosenColor && !modeColors(state).includes(chosenColor)) {
    throw new GameError("invalid_color", "That color is not active on this side.");
  }

  ensureNoActiveOneWindow(state);

  const stackWinnerId = jumpingIntoStack ? state.pendingStack?.roundWinnerId : undefined;
  if (jumpingIntoStack) {
    state.pendingStack = undefined;
    state.pendingChallenge = undefined;
  }
  // Only an accepted jump-in may take the turn.
  if (actingOutOfTurn) {
    current.drawnCardId = undefined;
    state.currentSeat = player.seat;
  }

  player.hand.splice(cardIndex, 1);
  player.cardCount = player.hand.length;
  player.drawnCardId = undefined;
  state.discardPile.push(card);
  recordNukePlayedCards(state, [card]);

  if (card.color) {
    state.activeColor = card.color;
  } else if (state.settings.modeId === "chaos" && isActiveChaosSpecialValue(card.value)) {
    state.activeColor = undefined;
  }

  if (chosenColor) {
    state.activeColor = chosenColor;
  }

  updateOneWindowForPlayedValue(state, player, card.value);
  pushLog(state, "play", `${player.nickname} played ${cardLabel(card)}.`, {
    kind: "cardPlayed",
    actorId: player.id,
    cardValue: card.value,
    ...(state.activeColor ? { color: state.activeColor } : {}),
    level: sameValueDiscardRun(state, card.value)
  });
  if (stacking && canStackCard(state, card, stacking)) {
    applyStackedCard(state, player, card);
  } else if (stacking) {
    applyDeflectedCard(state, player, card);
  } else {
    applyPlayedCard(state, player, card, handBefore, {
      resetStackFromJumpIn: jumpingIntoStack,
      ...(stackWinnerId ? { stackWinnerId } : {}),
      prevColor: activeColor ?? card.color ?? "red"
    });
  }

  if (
    state.phase === "playing" &&
    !player.finishedRank &&
    !state.pendingChallenge &&
    !state.pendingStack &&
    !state.pendingFlip &&
    !state.pendingDraw &&
    !effectBlocksActions(state) &&
    player.hand.length === 0
  ) {
    finishPlayerOrCompleteRound(state, player.id);
  }
}

export function playBatch(
  state: GameStateInternal,
  playerId: string,
  cardIds: string[],
  declaredColor?: Color
): void {
  ensurePlaying(state);
  ensureNoPendingOneCall(state);
  ensureNoPendingBatchPlay(state);
  ensureNoBlockingEffect(state);
  ensureNotPaused(state);

  if (!state.settings.batchEnabled) {
    throw new GameError("batch_disabled", "Batch Cards are disabled for this room.");
  }

  const player = currentPlayer(state);
  if (player.id !== playerId) {
    throw new GameError("not_your_turn", "It is not your turn.");
  }

  ensurePlayerInteractive(player);
  ensurePlayerInRound(player);
  ensureNoActiveOneWindow(state);

  // After drawing, the player committed to the drawn card: a batch is allowed
  // only when it includes that card (the FE forces it to be the starter).
  if (player.drawnCardId && !cardIds.includes(player.drawnCardId)) {
    throw new GameError("drawn_card_only", "You can only play the card you just drew.");
  }

  if (cardIds.length < 2 || new Set(cardIds).size !== cardIds.length) {
    throw new GameError("invalid_batch", "Choose at least two different cards for a batch.");
  }

  const cards = cardIds.map((cardId) => player.hand.find((card) => card.id === cardId));
  if (cards.some((card) => !card)) {
    throw new GameError("card_not_found", "A selected batch card is not in your hand.");
  }

  const orderedCards = cards as Card[];
  const value = orderedCards[0]!.value;
  if (orderedCards.some((card) => card.value !== value)) {
    throw new GameError("invalid_batch", "Every card in a batch must have the same value.");
  }
  if (!isBatchableValue(value)) {
    throw new GameError("invalid_batch", "Chaos special cards cannot be batched.");
  }
  if (isNukeCountdownActive(state) && orderedCards.some(isNukeBlockedCard)) {
    throw new GameError("nuke_blocked_card", "Wild and Chaos cards are blocked during the Nuke countdown.");
  }

  const needsColor = value === "wild" || value === "wild2" || value === "wild3" || value === "wild4" || value === "wildColor";
  if (needsColor && !declaredColor) {
    throw new GameError("color_required", "Choose a color for this Wild batch.");
  }

  if (!needsColor && declaredColor) {
    throw new GameError("invalid_batch", "Only Wild batches may declare a color.");
  }
  if (declaredColor && !modeColors(state).includes(declaredColor)) {
    throw new GameError("invalid_color", "That color is not active on this side.");
  }

  const stack = state.pendingStack;
  if (stack) {
    if (stack.targetPlayerId !== player.id || orderedCards.some((card) => !canStackCard(state, card, stack))) {
      throw new GameError("invalid_card", "Only matching draw cards can be batched onto this stack.");
    }
  } else {
    if (state.pendingChallenge) {
      throw new GameError("pending_challenge", "Resolve the Wild Draw Four challenge first.");
    }

    const activeColor = state.activeColor;
    const discardTop = topDiscard(state);
    if (!activeColor && !isAnyColorOpen(state, discardTop)) {
      throw new GameError("missing_color", "The active color is missing.");
    }

    const mode = getMode(state.settings);
    if (!mode.isPlayable(orderedCards[0]!, {
      playerId,
      activeColor: activeColor ?? "red",
      discardTop,
      hand: player.hand,
      playerCount: activePlayers(state).length
    })) {
      throw new GameError("invalid_card", "The first card in that batch cannot be played now.");
    }
  }

  const now = Date.now();
  const highestPing = activePlayers(state).reduce((highest, item) => Math.max(highest, item.connected ? leadPing(item.ping) : 0), 0);
  const leadMs = Math.max(BATCH_SYNC_MIN_LEAD_MS, Math.min(BATCH_SYNC_MAX_LEAD_MS, highestPing + BATCH_SYNC_EXTRA_MS));
  const intervalMs = Math.min(
    BATCH_MAX_CARD_INTERVAL_MS,
    Math.max(BATCH_MIN_CARD_INTERVAL_MS, Math.floor(BATCH_MAX_START_SPAN_MS / Math.max(1, orderedCards.length - 1)))
  );
  const startsAt = now + leadMs;

  state.seq += 1;
  state.pendingBatchPlay = {
    id: state.seq,
    playerId,
    cards: orderedCards,
    ...(declaredColor ? { declaredColor } : {}),
    startsAt,
    cardIntervalMs: intervalMs,
    resolvesAt: startsAt + intervalMs * (orderedCards.length - 1) + BATCH_FLIGHT_DURATION_MS,
    handBefore: [...player.hand],
    activeColorBefore: state.activeColor ?? "red"
  };
  player.drawnCardId = undefined;
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitPresentation(state, {
    kind: "batch",
    actorId: player.id,
    cardValue: value,
    ...(declaredColor ? { color: declaredColor } : {}),
    amount: orderedCards.length,
    level: Math.min(8, orderedCards.length),
    startsAt,
    resolvesAt: state.pendingBatchPlay.resolvesAt
  });
}

export function resolvePendingBatchPlay(state: GameStateInternal): boolean {
  const pending = state.pendingBatchPlay;
  if (!pending || Date.now() < pending.resolvesAt) {
    return false;
  }

  state.pendingBatchPlay = undefined;
  const player = findPlayer(state, pending.playerId);
  if (state.phase !== "playing" || player.finishedRank || currentPlayer(state).id !== player.id) {
    return false;
  }

  const selectedIds = new Set(pending.cards.map((card) => card.id));
  if (pending.cards.some((card) => !player.hand.some((held) => held.id === card.id))) {
    setTurnDeadline(state);
    return false;
  }

  player.hand = player.hand.filter((card) => !selectedIds.has(card.id));
  player.cardCount = player.hand.length;
  player.calledOne = false;
  state.discardPile.push(...pending.cards);
  recordNukePlayedCards(state, pending.cards);

  const finalCard = pending.cards.at(-1)!;
  const finalColor = pending.declaredColor ?? finalCard.color ?? state.activeColor;
  if (finalColor) {
    state.activeColor = finalColor;
  }
  updateOneWindowForPlayedValue(state, player, finalCard.value);
  pushLog(state, "batch", `${player.nickname} played a batch of ${pending.cards.length} ${batchValueLabel(finalCard)} cards.`, false);
  applyBatchCards(state, player, pending.cards, pending.handBefore, pending.activeColorBefore);

  if (!state.pendingChallenge && !state.pendingStack && !state.pendingFlip && !state.pendingDraw && player.hand.length === 0) {
    finishPlayerOrCompleteRound(state, player.id);
  }

  return true;
}

function scheduleFlip(state: GameStateInternal, playerId: string, count: number, opening = false): void {
  if (state.settings.modeId !== "flip" || count < 1) {
    advanceTurn(state);
    return;
  }
  const fromSide = state.flipSide ?? "light";
  const startsAt = Date.now() + flipSyncLead(state);
  const transitionTimes = Array.from({ length: count }, (_, index) => startsAt + index * FLIP_STEP_MS);
  const toSide = count % 2 === 0 ? fromSide : fromSide === "light" ? "dark" : "light";
  state.flipEventSeq += 1;
  state.pendingFlip = {
    id: state.flipEventSeq,
    playerId,
    fromSide,
    toSide,
    transitionTimes,
    resolvesAt: transitionTimes.at(-1)! + FLIP_SETTLE_MS,
    ...(opening ? { opening: true } : {})
  };
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitPresentation(state, {
    kind: "flip",
    actorId: playerId,
    amount: count,
    level: Math.min(8, count),
    startsAt,
    resolvesAt: state.pendingFlip.resolvesAt
  });
  pushLog(state, "play", `${findPlayer(state, playerId).nickname} flipped the deck ${count} time${count === 1 ? "" : "s"}.`, false);
}

export function resolvePendingFlip(state: GameStateInternal): boolean {
  const pending = state.pendingFlip;
  if (!pending || Date.now() < pending.resolvesAt) return false;
  state.pendingFlip = undefined;
  state.flipSide = pending.toSide;
  const zones = [state.drawPile, state.discardPile, ...state.players.map((player) => player.hand)];
  if (state.dealQueue) zones.push(state.dealQueue.cards);
  if (state.pendingDraw?.reveal) zones.push([state.pendingDraw.reveal.card]);
  for (const zone of zones) {
    for (const card of zone) applyFlipSide(card, pending.toSide);
  }
  const top = state.discardPile.at(-1);
  if (top?.color) state.activeColor = top.color;
  const player = state.players.find((item) => item.id === pending.playerId);
  if (state.phase !== "playing") return true;
  if (pending.opening || !player) {
    setTurnDeadline(state);
    return true;
  }
  updateOneWindowAfterPlay(state, player);
  if (player.hand.length === 0) {
    finishPlayerOrCompleteRound(state, player.id);
  } else {
    advanceTurn(state);
  }
  return true;
}

function flipSyncLead(state: GameStateInternal): number {
  const maxPing = Math.max(...state.players.filter(isAvailablePlayer).map((player) => leadPing(player.ping)), 0);
  return Math.max(FLIP_SYNC_MIN_LEAD_MS, Math.ceil(maxPing / 2) + FLIP_SYNC_EXTRA_MS);
}

function leadPing(ping: number): number {
  return Math.min(ping, PING_LEAD_CAP_MS);
}

export function drawCard(state: GameStateInternal, playerId: string, automated = false): void {
  ensurePlaying(state);
  ensureNoPendingOneCall(state);
  ensureNoPendingBatchPlay(state);
  ensureNoBlockingEffect(state);
  ensureNotPaused(state);
  ensureNoPendingChallenge(state);
  const player = currentPlayer(state);

  if (player.id !== playerId) {
    throw new GameError("not_your_turn", "It is not your turn.");
  }

  if (!automated) {
    ensurePlayerInteractive(player);
  }

  if (player.drawnCardId) {
    throw new GameError("already_drew", "You already drew a card this turn.");
  }

  ensureNoActiveOneWindow(state);

  if (state.pendingStack) {
    resolveStackDraw(state, player);
    return;
  }

  player.calledOne = false;
  pushLog(state, "draw", `${player.nickname} drew one card.`);
  queueNormalDraw(state, player, automated);
}

export function playDrawn(state: GameStateInternal, playerId: string, play: boolean, declaredColor?: Color): void {
  ensurePlaying(state);
  ensureNoPendingOneCall(state);
  ensureNoPendingBatchPlay(state);
  ensureNoBlockingEffect(state);
  ensureNotPaused(state);
  ensureNoPendingChallenge(state);
  const player = currentPlayer(state);

  if (player.id !== playerId) {
    throw new GameError("not_your_turn", "It is not your turn.");
  }

  ensurePlayerInteractive(player);

  if (!player.drawnCardId) {
    throw new GameError("no_drawn_card", "There is no drawn card to resolve.");
  }

  if (play) {
    playCard(state, playerId, player.drawnCardId, declaredColor);
    return;
  }

  ensureNoActiveOneWindow(state);

  player.drawnCardId = undefined;
  pushLog(state, "draw", `${player.nickname} passed after drawing.`);
  advanceTurn(state);
}

export function callOne(state: GameStateInternal, playerId: string, automated = false): void {
  ensurePlaying(state);
  ensureNoPendingBatchPlay(state);
  ensureNoBlockingEffect(state);
  ensureNotPaused(state);
  const player = findPlayer(state, playerId);
  if (!automated) {
    ensurePlayerInteractive(player);
  }
  const oneWindow = state.oneWindow;
  const now = Date.now();

  if (state.pendingOneCall?.playerId === playerId) {
    return;
  }

  if (
    player.finishedRank ||
    player.hand.length !== 1 ||
    !oneWindow ||
    oneWindow.playerId !== playerId ||
    now < oneWindow.opensAt ||
    now > oneWindow.deadline
  ) {
    throw new GameError("cannot_call_one", "You can only call One while your One window is open.");
  }

  // Auto-called One (away/disconnected): finalize immediately and close the
  // window so an absent player cannot be caught while the bot covers for them.
  if (automated) {
    player.calledOne = true;
    state.oneWindow = undefined;
    state.pendingOneCall = undefined;
    pushLog(state, "one", `${player.nickname} called One.`, { kind: "one", actorId: player.id });
    return;
  }

  const effectiveAt = now - uplinkDelay(player);
  if (state.pendingOneCatch && state.pendingOneCatch.effectiveAt < effectiveAt) {
    return;
  }
  // Do not finalize instantly: a catch pressed earlier on a slower link may
  // still be on its way, and it has to win. A later one never does.
  state.pendingOneCatch = undefined;
  state.pendingOneCall = {
    playerId,
    effectiveAt,
    resolvesAt: Math.max(now + ONE_CALL_MIN_SETTLE_MS, claimSettlesAt(state, effectiveAt, player.id, player.id))
  };
}

/** Estimated time a player's action spent travelling here. Capped, so a false ping report gains little. */
function uplinkDelay(player: PlayerState): number {
  return Math.ceil(leadPing(player.ping) / 2);
}

/** When every action taken before `effectiveAt` by someone else who can still claim this window has arrived. */
function claimSettlesAt(state: GameStateInternal, effectiveAt: number, claimantId: string, ownerId: string): number {
  const owner = findPlayer(state, ownerId);
  let settlesAt = effectiveAt;
  for (const rival of state.players) {
    if (rival.id === claimantId || !isAvailablePlayer(rival)) continue;
    if (rival.id !== ownerId && state.settings.teamsEnabled && rival.team === owner.team) continue;
    const delay = uplinkDelay(rival);
    if (delay > 0) settlesAt = Math.max(settlesAt, effectiveAt + delay + ONE_CLAIM_JITTER_MS);
  }
  return settlesAt;
}

export function catchOne(state: GameStateInternal, catcherId: string, targetId: string): void {
  ensurePlaying(state);
  ensureNoPendingBatchPlay(state);
  ensureNotPaused(state);
  const catcher = findPlayer(state, catcherId);
  ensurePlayerInteractive(catcher);
  const target = findPlayer(state, targetId);
  const oneWindow = state.oneWindow;
  const pendingCall = state.pendingOneCall?.playerId === targetId ? state.pendingOneCall : undefined;
  const catchDeadline = oneWindow ? Math.max(oneWindow.deadline, pendingCall?.resolvesAt ?? 0) : 0;
  const now = Date.now();
  const effectiveAt = now - uplinkDelay(catcher);

  if (catcherId === targetId) {
    throw new GameError("catch_failed", "You cannot catch yourself.");
  }

  if (state.settings.teamsEnabled && catcher.team === target.team) {
    throw new GameError("cannot_catch_partner", "You cannot catch your own partner.");
  }

  if (
    catcher.finishedRank ||
    target.finishedRank ||
    target.calledOne ||
    target.hand.length !== 1 ||
    !oneWindow ||
    oneWindow.playerId !== targetId ||
    now < oneWindow.opensAt ||
    now > catchDeadline ||
    (pendingCall && effectiveAt >= pendingCall.effectiveAt)
  ) {
    throw new GameError("catch_failed", "That player cannot be caught now.");
  }

  const rivalCatch = state.pendingOneCatch;
  if (rivalCatch && rivalCatch.effectiveAt <= effectiveAt) {
    return;
  }
  state.pendingOneCall = undefined;
  state.pendingOneCatch = undefined;
  const resolvesAt = claimSettlesAt(state, effectiveAt, catcherId, targetId);
  if (resolvesAt > now) {
    state.pendingOneCatch = { catcherId, targetId, effectiveAt, resolvesAt };
    return;
  }
  finalizeCatch(state, catcher, target);
}

export function resolvePendingOneCatch(state: GameStateInternal): boolean {
  const pending = state.pendingOneCatch;
  if (!pending || Date.now() < pending.resolvesAt || state.pauseReason) {
    return false;
  }

  state.pendingOneCatch = undefined;
  const catcher = findPlayerFast(state, pending.catcherId);
  const target = findPlayerFast(state, pending.targetId);
  if (state.phase === "playing" && catcher && target?.hand.length === 1 && state.oneWindow?.playerId === target.id) {
    finalizeCatch(state, catcher, target);
  }
  return true;
}

function finalizeCatch(state: GameStateInternal, catcher: PlayerState, target: PlayerState): void {
  // Closing the window is the double-catch guard; the caught player must NOT
  // be credited with a One call they never made.
  closeOneWindowForPlayer(state, target.id);
  pushLog(state, "one", `${catcher.nickname} caught ${target.nickname}.`, {
    kind: "catch",
    actorId: catcher.id,
    targetIds: [target.id],
    amount: 2
  });
  queueFixedDraw(state, target, 2, "catch", { type: "setDeadline" });
}

export function resolvePendingOneCall(state: GameStateInternal): boolean {
  const pending = state.pendingOneCall;
  if (!pending || Date.now() < pending.resolvesAt) {
    return false;
  }

  finalizePendingOneCall(state);
  settlePendingStackIfUnstackable(state);
  return true;
}

// Lets the room ticker close stale windows and broadcast, so every client
// hides its One/Catch buttons in sync with the server instead of guessing
// from its own clock. Expiring is silent: missing the call only costs cards
// when another player actually catches it.
export function expireOneWindow(state: GameStateInternal): boolean {
  if (!state.oneWindow || Date.now() <= state.oneWindow.deadline || hasPendingOneClaim(state, state.oneWindow.playerId)) {
    return false;
  }

  closeOneWindowForPlayer(state, state.oneWindow.playerId);
  settlePendingStackIfUnstackable(state);
  return true;
}

export function resolveChallenge(state: GameStateInternal, playerId: string, accept: boolean, automated = false): void {
  ensurePlaying(state);
  ensureNoPendingOneCall(state);
  ensureNoPendingBatchPlay(state);
  ensureNotPaused(state);
  const pending = state.pendingChallenge;
  if (!pending) {
    throw new GameError("no_challenge", "There is no Wild Draw Four to challenge.");
  }

  if (pending.challengerId !== playerId) {
    throw new GameError("not_challenger", "Only the affected player can resolve this challenge.");
  }

  ensureNoActiveOneWindow(state);

  const offender = findPlayer(state, pending.offenderId);
  const challenger = findPlayer(state, pending.challengerId);
  if (!automated) {
    ensurePlayerInteractive(challenger);
  }
  const challengeableStack =
    state.pendingStack?.challengeable &&
    state.pendingStack.targetPlayerId === pending.challengerId &&
    state.pendingStack.offenderId === pending.offenderId
      ? state.pendingStack
      : undefined;
  state.pendingChallenge = undefined;
  if (challengeableStack) {
    state.pendingStack = undefined;
  }

  if (!accept) {
    const totalDraw = challengeableStack?.totalDraw ?? pending.drawCount ?? 4;
    state.currentSeat = seatAfter(state, challenger.seat);
    pushLog(state, "challenge", totalDraw === 4 ? `${challenger.nickname} took four cards.` : `${challenger.nickname} took ${totalDraw} cards.`);
    queueFixedDraw(state, challenger, totalDraw, "challenge", {
      type: "setDeadline",
      offenderId: offender.id,
      preserveOneState: true
    });
  } else if (pending.guilty) {
    state.currentSeat = challenger.seat;
    pushLog(state, "challenge", `${challenger.nickname} won the challenge.`);
    queueFixedDraw(state, offender, pending.drawCount ?? 4, "challenge", {
      type: "setDeadline",
      offenderId: offender.id,
      preserveOneState: true
    });
  } else {
    const drawCount = (pending.drawCount ?? 4) + 2;
    state.currentSeat = seatAfter(state, challenger.seat);
    pushLog(state, "challenge", `${challenger.nickname} lost the challenge and drew ${drawCount} cards.`);
    queueFixedDraw(state, challenger, drawCount, "challenge", {
      type: "setDeadline",
      offenderId: offender.id,
      preserveOneState: true
    });
  }
}

export function handleTurnTimeout(state: GameStateInternal): boolean {
  const pause = syncPauseState(state);
  if (pause.paused) {
    return pause.changed;
  }

  if (state.pendingBatchPlay || state.pendingFlip || state.pendingDraw || effectBlocksActions(state)) {
    return false;
  }

  if (state.phase !== "playing" || !state.turnDeadline || Date.now() < state.turnDeadline) {
    return false;
  }

  if (state.pendingOneCall) {
    if (Date.now() >= state.pendingOneCall.resolvesAt) {
      finalizePendingOneCall(state);
      return true;
    }

    return false;
  }

  if (hasActiveOneWindow(state)) {
    return false;
  }

  const pending = state.pendingChallenge;
  if (pending) {
    // An unanswered Wild Draw Four must not stall the game forever: when the
    // turn timer lapses, resolve it as if the challenger declined.
    const challenger = findPlayer(state, pending.challengerId);
    markMissedDisconnectedTurn(state, challenger);
    resolveChallenge(state, challenger.id, false, true);
    return true;
  }

  if (state.pendingStack) {
    const player = currentPlayer(state);
    markMissedDisconnectedTurn(state, player);
    resolveStackDraw(state, player);
    return true;
  }

  const player = currentPlayer(state);
  markMissedDisconnectedTurn(state, player);
  if (player.drawnCardId) {
    player.drawnCardId = undefined;
    pushLog(state, "draw", `${player.nickname} passed after drawing.`);
    advanceTurn(state);
  } else {
    state.currentSeat = seatAfter(state, player.seat);
    pushLog(state, "draw", `${player.nickname} timed out and drew one card.`);
    queueFixedDraw(state, player, 1, "timeout", { type: "setDeadline" });
  }
  return true;
}

interface PlayerMeta {
  resumeToken: string;
  drawnCardId?: string;
  dealing: boolean;
}

export interface BroadcastFrame {
  frameId: number;
  serverNow: number;
  phase: GamePhase;
  sharedBase: Omit<GameSnapshot, "players" | "self" | "pendingChaos" | "pendingDraw">;
  basePlayers: PublicPlayer[];
  playersWithAllOpposite: PublicPlayer[];
  oppositeHandsByIndex: Array<OpponentCardFace[] | undefined>;
  oppositeModeTag: string;
  hasOppositeHands: boolean;
  playerById: Map<string, PlayerState>;
  playerIndexById: Map<string, number>;
  viewerById: Map<string, ViewerState>;
  /** Indexed in lockstep with `basePlayers` to avoid per-frame Map allocations. */
  playerHandsByIndex: Card[][];
  playerMetaByIndex: PlayerMeta[];
  viewerRolesById: Map<string, Exclude<ParticipantRole, "player">>;
  buildSelfState: (playerId: string) => PrivatePlayerState | undefined;
  sharedPendingChaosBase?: PendingChaosState;
  pendingChaosChooserId?: string;
  pendingChaosTargetId?: string;
  pendingChaosTargetCards?: Card[];
  sharedPendingDrawOther?: PendingDrawState;
  pendingDrawPlayerId?: string;
  pendingDrawSelf?: PendingDrawState;
  lastLogSeq: number;
  lastPresSeq: number;
  settingsRef: RoomSettings;
  viewers: PublicViewer[];
}

export interface DeltaBroadcastBatch {
  frame: BroadcastFrame;
  sharedDelta: GameSnapshotDelta | null;
  canUseSharedDelta: (playerId?: string) => boolean;
  deltaFor: (playerId?: string) => GameSnapshotDelta | null;
  fullSnapshotFor: (playerId?: string) => GameSnapshot;
}

function sameCard(a: Card, b: Card): boolean {
  return a === b || (a.id === b.id && a.color === b.color && a.value === b.value && a.side === b.side && a.deckIndex === b.deckIndex);
}

function sameCardArray(a: Card[] | undefined, b: Card[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (!sameCard(a[i]!, b[i]!)) return false;
  }
  return true;
}

function sameOppositeFace(a: OpponentCardFace, b: OpponentCardFace): boolean {
  return a === b || (a.trackingId === b.trackingId && a.color === b.color && a.value === b.value && a.side === b.side);
}

function sameViewers(a: PublicViewer[], b: PublicViewer[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i]!;
    const y = b[i]!;
    if (x.id !== y.id || x.nickname !== y.nickname || x.avatarId !== y.avatarId || x.connected !== y.connected || x.role !== y.role) {
      return false;
    }
  }
  return true;
}

function sameOneWindow(a: OneWindow | undefined, b: OneWindow | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.playerId === b.playerId &&
    a.opensAt === b.opensAt &&
    a.deadline === b.deadline &&
    a.callPending === b.callPending &&
    a.callResolvesAt === b.callResolvesAt
  );
}

// Zero-allocation structural equality (avoids Object.keys arrays & JSON.stringify).
function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  let countA = 0;
  for (const key in objA) {
    if (!Object.prototype.hasOwnProperty.call(objA, key)) continue;
    countA += 1;
    if (!Object.prototype.hasOwnProperty.call(objB, key) || !deepEqual(objA[key], objB[key])) return false;
  }
  let countB = 0;
  for (const key in objB) {
    if (Object.prototype.hasOwnProperty.call(objB, key)) countB += 1;
  }
  return countA === countB;
}

const getCardItemId = (card: Card): string => card.id;
const getOppFaceId = (face: OpponentCardFace): string => face.trackingId;

// Computes an order-preserving list patch `{ remove?, add? }` if `next` equals
// `[...prev.filter(notRemoved), ...added]` AND the patch is smaller than `next`;
// returns null when full replacement is required or cheaper.
function computeOrderedListPatch<T>(
  prev: T[],
  next: T[],
  sameItem: (a: T, b: T) => boolean,
  getId: (item: T) => string
): { remove?: string[]; add?: T[] } | null {
  const prevLen = prev.length;
  const nextLen = next.length;
  if (prevLen === 0 || nextLen === 0) return null;

  // Fast path 1: 1 item removed (standard play) — zero Map allocation.
  if (nextLen === prevLen - 1) {
    let removedId: string | null = null;
    let i = 0;
    let j = 0;
    while (i < prevLen && j < nextLen) {
      if (sameItem(prev[i]!, next[j]!)) {
        i += 1;
        j += 1;
      } else if (removedId === null) {
        removedId = getId(prev[i]!);
        i += 1;
      } else {
        removedId = null;
        break;
      }
    }
    if (j === nextLen) {
      if (removedId === null && i === prevLen - 1) removedId = getId(prev[i]!);
      if (removedId !== null) return 1 < nextLen ? { remove: [removedId] } : null;
    }
  }

  // Fast path 2: k items appended at end (draw / penalty) — zero Map allocation.
  if (nextLen > prevLen) {
    let prefixMatches = true;
    for (let i = 0; i < prevLen; i += 1) {
      if (!sameItem(prev[i]!, next[i]!)) {
        prefixMatches = false;
        break;
      }
    }
    if (prefixMatches) {
      return nextLen - prevLen < nextLen ? { add: next.slice(prevLen) } : null;
    }
  }

  const nextById = new Map<string, T>();
  for (let i = 0; i < nextLen; i += 1) {
    nextById.set(getId(next[i]!), next[i]!);
  }

  const remove: string[] = [];
  let keptCursor = 0;
  for (let i = 0; i < prevLen; i += 1) {
    const p = prev[i]!;
    const id = getId(p);
    if (!nextById.has(id)) {
      remove.push(id);
    } else {
      if (keptCursor >= nextLen || !sameItem(p, next[keptCursor]!)) {
        return null;
      }
      keptCursor += 1;
    }
  }

  const add = keptCursor < nextLen ? next.slice(keptCursor) : [];
  if (remove.length === 0 && add.length === 0) return {};
  if (remove.length + add.length >= nextLen) return null;

  const patch: { remove?: string[]; add?: T[] } = {};
  if (remove.length > 0) patch.remove = remove;
  if (add.length > 0) patch.add = add;
  return patch;
}

function computeOppositeHandPatch(prev: OpponentCardFace[], next: OpponentCardFace[]): OppositeHandPatch | null {
  return computeOrderedListPatch(prev, next, sameOppositeFace, getOppFaceId);
}

function computeSelfHandPatch(
  prevCards: Card[],
  nextCards: Card[],
  prevDrawnId: string | undefined,
  nextDrawnId: string | undefined
): SelfHandPatch | null {
  if (prevCards.length === 0 && nextCards.length === 0) {
    return prevDrawnId === nextDrawnId ? null : { drawnCardId: nextDrawnId ?? null };
  }
  const patch = computeOrderedListPatch(prevCards, nextCards, sameCard, getCardItemId);
  if (!patch) return null;
  if (prevDrawnId !== nextDrawnId) {
    return { ...patch, drawnCardId: nextDrawnId ?? null };
  }
  return patch;
}

// O(players) fast path for coalesced ping-only flushes: skips all hand,
// oppositeHand, viewer, log, and presentation diffing completely.
export function buildPingOnlyBroadcast(
  state: GameStateInternal,
  prevFrame: BroadcastFrame,
  frameId: number
): { frame: BroadcastFrame; delta: GameSnapshotDelta } | null {
  const ordered = sortedPlayers(state);
  if (ordered.length !== prevFrame.basePlayers.length) {
    return null;
  }

  const serverNow = Date.now();
  const patches: PlayerDelta[] = [];
  let nextBasePlayers: PublicPlayer[] | null = null;
  let nextPlayersWithAllOpposite: PublicPlayer[] | null = null;

  for (let i = 0; i < ordered.length; i += 1) {
    const player = ordered[i]!;
    const prevPub = prevFrame.basePlayers[i]!;
    if (player.id !== prevPub.id) {
      return null;
    }
    if (player.ping !== prevPub.ping) {
      patches.push({ id: player.id, ping: player.ping });
      if (!nextBasePlayers) {
        nextBasePlayers = prevFrame.basePlayers.slice();
        nextPlayersWithAllOpposite = prevFrame.hasOppositeHands
          ? prevFrame.playersWithAllOpposite.slice()
          : nextBasePlayers;
      }
      const updatedPub: PublicPlayer = { ...prevPub, ping: player.ping };
      nextBasePlayers[i] = updatedPub;
      if (prevFrame.hasOppositeHands && nextPlayersWithAllOpposite) {
        const opp = prevFrame.oppositeHandsByIndex[i];
        nextPlayersWithAllOpposite[i] = opp ? { ...updatedPub, oppositeHand: opp } : updatedPub;
      }
    }
  }

  const finalBasePlayers = nextBasePlayers ?? prevFrame.basePlayers;
  const finalPlayersWithAllOpposite = nextPlayersWithAllOpposite ?? prevFrame.playersWithAllOpposite;
  const nextFrame: BroadcastFrame = {
    ...prevFrame,
    frameId,
    serverNow,
    sharedBase: {
      ...prevFrame.sharedBase,
      frameId,
      serverNow
    },
    basePlayers: finalBasePlayers,
    playersWithAllOpposite: finalPlayersWithAllOpposite
  };

  const delta: GameSnapshotDelta = {
    baseFrameId: prevFrame.frameId,
    frameId,
    seq: prevFrame.sharedBase.seq,
    serverNow,
    ...(patches.length > 0 ? { playerPatches: patches } : {})
  };

  return { frame: nextFrame, delta };
}

const EMPTY_VIEWERS: PublicViewer[] = [];
const EMPTY_CARDS: Card[] = [];

function samePublicPlayerFields(prev: PublicPlayer, player: PlayerState): boolean {
  return (
    prev.id === player.id &&
    prev.nickname === player.nickname &&
    prev.avatarId === player.avatarId &&
    prev.seat === player.seat &&
    prev.cardCount === player.hand.length &&
    prev.score === player.score &&
    prev.connected === player.connected &&
    prev.away === player.away &&
    prev.isHost === player.isHost &&
    prev.ready === player.ready &&
    prev.calledOne === player.calledOne &&
    prev.autoPlay === player.autoPlay &&
    prev.missedDisconnectedTurns === player.missedDisconnectedTurns &&
    prev.ping === player.ping &&
    prev.finishedRank === (player.finishedRank || undefined) &&
    Boolean(prev.chaosBusted) === Boolean(player.chaosBusted) &&
    prev.team === player.team &&
    prev.isBot === player.isBot
  );
}

export function captureBroadcastFrame(
  state: GameStateInternal,
  frameId = 0,
  prevFrame: BroadcastFrame | null = null
): BroadcastFrame {
  const serverNow = Date.now();
  const orderedPlayers = sortedPlayers(state);
  const viewerCount = state.viewers.length;
  let viewers: PublicViewer[];
  if (viewerCount === 0) {
    viewers = prevFrame && prevFrame.viewers.length === 0 ? prevFrame.viewers : EMPTY_VIEWERS;
  } else if (
    prevFrame &&
    prevFrame.viewers.length === viewerCount &&
    state.viewers.every((v) => {
      const pv = prevFrame.viewerById.get(v.id);
      return pv !== undefined && pv.nickname === v.nickname && pv.avatarId === v.avatarId && pv.connected === v.connected && pv.role === v.role;
    })
  ) {
    viewers = prevFrame.viewers;
  } else {
    viewers = sortedViewers(state).map((viewer) => ({ ...viewer }));
  }

  const drawPileCount =
    state.drawPile.length + Math.max(0, (state.dealQueue?.cards.length ?? 0) - (state.dealQueue?.nextIndex ?? 0));

  const logLen = state.actionLog.length;
  const lastLogSeq = logLen > 0 ? state.actionLog[logLen - 1]!.seq : 0;
  const actionLog =
    prevFrame &&
    prevFrame.lastLogSeq === lastLogSeq &&
    prevFrame.sharedBase.actionLog.length === Math.min(30, logLen)
      ? prevFrame.sharedBase.actionLog
      : logLen > 30
        ? state.actionLog.slice(-30)
        : state.actionLog.slice();

  const presLen = state.presentationEvents.length;
  const lastPresSeq = presLen > 0 ? state.presentationEvents[presLen - 1]!.seq : 0;
  const presentationEvents =
    prevFrame &&
    prevFrame.lastPresSeq === lastPresSeq &&
    (prevFrame.sharedBase.presentationEvents?.length ?? 0) === Math.min(PRESENTATION_EVENT_HISTORY, presLen)
      ? prevFrame.sharedBase.presentationEvents!
      : presLen > PRESENTATION_EVENT_HISTORY
        ? state.presentationEvents.slice(-PRESENTATION_EVENT_HISTORY)
        : state.presentationEvents.slice();

  const discardTop = state.discardPile.at(-1);
  const prevDiscard = prevFrame?.sharedBase.discardTop;
  const publicDiscardTop = discardTop
    ? prevDiscard && sameCard(prevDiscard, discardTop)
      ? prevDiscard
      : publicCard(discardTop)
    : undefined;

  const currentPlayerId =
    state.phase === "playing" && activePlayerCount(state) > 0 ? currentPlayer(state).id : undefined;
  const publicBatch = state.pendingBatchPlay
    ? {
        id: state.pendingBatchPlay.id,
        playerId: state.pendingBatchPlay.playerId,
        cards: state.pendingBatchPlay.cards.map(publicCard),
        ...(state.pendingBatchPlay.declaredColor ? { declaredColor: state.pendingBatchPlay.declaredColor } : {}),
        startsAt: state.pendingBatchPlay.startsAt,
        cardIntervalMs: state.pendingBatchPlay.cardIntervalMs,
        resolvesAt: state.pendingBatchPlay.resolvesAt
      }
    : undefined;
  const roundDeal = state.roundDeal ? publicRoundDeal(state.roundDeal) : undefined;
  const drawPileBack =
    state.settings.modeId === "flip" && state.flipSide && state.phase !== "lobby" && state.drawPile.length > 0
      ? oppositeCardFace(state.drawPile.at(-1)!, state.flipSide)
      : undefined;
  const oneWindow = state.oneWindow
    ? {
        ...state.oneWindow,
        ...(state.pendingOneCall?.playerId === state.oneWindow.playerId
          ? { callPending: true, callResolvesAt: state.pendingOneCall.resolvesAt }
          : {})
      }
    : undefined;

  const isPeekReveal = state.pendingChaos?.kind === "peek" && state.pendingChaos.phase === "reveal";
  const isFlipPlaying = state.settings.modeId === "flip" && state.phase === "playing" && Boolean(state.flipSide);
  const hasOppositeHands = isPeekReveal || isFlipPlaying;
  const oppositeModeTag = isPeekReveal ? "PK" : isFlipPlaying ? `FL:${state.flipSide}` : "";
  const isDealingPhase = state.phase === "dealing";

  const playerCount = orderedPlayers.length;
  let sameRoster = prevFrame !== null && prevFrame.basePlayers.length === playerCount;
  if (sameRoster) {
    for (let i = 0; i < playerCount; i += 1) {
      if (prevFrame!.basePlayers[i]!.id !== orderedPlayers[i]!.id) {
        sameRoster = false;
        break;
      }
    }
  }

  const basePlayers: PublicPlayer[] = new Array(playerCount);
  const oppositeHandsByIndex: Array<OpponentCardFace[] | undefined> = hasOppositeHands ? new Array(playerCount) : [];
  const playerById = sameRoster ? prevFrame!.playerById : new Map<string, PlayerState>();
  const playerIndexById = sameRoster ? prevFrame!.playerIndexById : new Map<string, number>();
  const playerHandsByIndex: Card[][] = new Array(playerCount);
  const playerMetaByIndex: PlayerMeta[] = new Array(playerCount);
  const canReusePrevOpposite =
    hasOppositeHands && prevFrame !== null && prevFrame.hasOppositeHands && prevFrame.oppositeModeTag === oppositeModeTag;

  let anyBaseOrOppositeChanged = !sameRoster || !canReusePrevOpposite;

  for (let i = 0; i < playerCount; i += 1) {
    const player = orderedPlayers[i]!;
    if (!sameRoster) {
      playerById.set(player.id, player);
      playerIndexById.set(player.id, i);
    }

    const prevIdx = sameRoster ? i : prevFrame?.playerIndexById.get(player.id);
    const prevPub = sameRoster ? prevFrame!.basePlayers[i]! : undefined;
    if (prevPub && samePublicPlayerFields(prevPub, player)) {
      basePlayers[i] = prevPub;
    } else {
      anyBaseOrOppositeChanged = true;
      const pub: PublicPlayer = {
        id: player.id,
        nickname: player.nickname,
        avatarId: player.avatarId,
        seat: player.seat,
        cardCount: player.hand.length,
        score: player.score,
        connected: player.connected,
        away: player.away,
        isHost: player.isHost,
        ready: player.ready,
        calledOne: player.calledOne,
        autoPlay: player.autoPlay,
        missedDisconnectedTurns: player.missedDisconnectedTurns,
        ping: player.ping
      };
      if (player.finishedRank) pub.finishedRank = player.finishedRank;
      if (player.chaosBusted) pub.chaosBusted = true;
      if (player.team !== undefined) pub.team = player.team;
      if (player.isBot) pub.isBot = true;
      basePlayers[i] = pub;
    }

    const prevHand = prevIdx !== undefined ? prevFrame!.playerHandsByIndex[prevIdx] : undefined;
    const handUnchanged = !isDealingPhase && prevHand !== undefined && sameCardArray(prevHand, player.hand);
    let handSnapshot: Card[];
    if (isDealingPhase) {
      handSnapshot = EMPTY_CARDS;
    } else if (handUnchanged) {
      handSnapshot = prevHand!;
    } else {
      const hLen = player.hand.length;
      handSnapshot = new Array<Card>(hLen);
      for (let h = 0; h < hLen; h += 1) {
        handSnapshot[h] = publicCard(player.hand[h]!);
      }
    }
    playerHandsByIndex[i] = handSnapshot;

    const prevMeta = prevIdx !== undefined ? prevFrame!.playerMetaByIndex[prevIdx] : undefined;
    if (
      prevMeta &&
      prevMeta.resumeToken === player.resumeToken &&
      prevMeta.drawnCardId === player.drawnCardId &&
      prevMeta.dealing === isDealingPhase
    ) {
      playerMetaByIndex[i] = prevMeta;
    } else {
      playerMetaByIndex[i] = player.drawnCardId
        ? { resumeToken: player.resumeToken, drawnCardId: player.drawnCardId, dealing: isDealingPhase }
        : { resumeToken: player.resumeToken, dealing: isDealingPhase };
    }

    if (hasOppositeHands) {
      if (canReusePrevOpposite && handUnchanged && prevIdx !== undefined && prevFrame!.oppositeHandsByIndex[prevIdx]) {
        oppositeHandsByIndex[i] = prevFrame!.oppositeHandsByIndex[prevIdx];
      } else {
        anyBaseOrOppositeChanged = true;
        if (isPeekReveal) {
          const faces = new Array<OpponentCardFace>(player.hand.length);
          for (let h = 0; h < player.hand.length; h += 1) {
            const card = player.hand[h]!;
            faces[h] = card.side
              ? { trackingId: card.id, color: card.color, value: card.value, side: card.side }
              : { trackingId: card.id, color: card.color, value: card.value };
          }
          oppositeHandsByIndex[i] = faces;
        } else {
          const faces: OpponentCardFace[] = [];
          const side = state.flipSide!;
          for (let h = 0; h < player.hand.length; h += 1) {
            const face = oppositeCardFace(player.hand[h]!, side);
            if (face) faces.push(face);
          }
          oppositeHandsByIndex[i] = faces;
        }
      }
    }
  }

  let playersWithAllOpposite: PublicPlayer[];
  if (!hasOppositeHands) {
    playersWithAllOpposite = basePlayers;
  } else if (!anyBaseOrOppositeChanged && prevFrame) {
    playersWithAllOpposite = prevFrame.playersWithAllOpposite;
  } else if (sameRoster && canReusePrevOpposite && prevFrame) {
    playersWithAllOpposite = prevFrame.playersWithAllOpposite.slice();
    for (let i = 0; i < playerCount; i += 1) {
      if (basePlayers[i] !== prevFrame.basePlayers[i] || oppositeHandsByIndex[i] !== prevFrame.oppositeHandsByIndex[i]) {
        const opp = oppositeHandsByIndex[i];
        playersWithAllOpposite[i] = opp ? { ...basePlayers[i]!, oppositeHand: opp } : basePlayers[i]!;
      }
    }
  } else {
    playersWithAllOpposite = new Array<PublicPlayer>(playerCount);
    for (let i = 0; i < playerCount; i += 1) {
      const opp = oppositeHandsByIndex[i];
      playersWithAllOpposite[i] = opp ? { ...basePlayers[i]!, oppositeHand: opp } : basePlayers[i]!;
    }
  }

  let viewerById: Map<string, ViewerState>;
  let viewerRolesById: Map<string, Exclude<ParticipantRole, "player">>;
  if (prevFrame && viewers === prevFrame.viewers) {
    viewerById = prevFrame.viewerById;
    viewerRolesById = prevFrame.viewerRolesById;
  } else {
    viewerById = new Map<string, ViewerState>();
    viewerRolesById = new Map<string, Exclude<ParticipantRole, "player">>();
    for (let i = 0; i < viewerCount; i += 1) {
      const viewer = state.viewers[i]!;
      viewerById.set(viewer.id, viewer);
      viewerRolesById.set(viewer.id, viewer.role);
    }
  }

  let selfStateCache: Map<string, PrivatePlayerState> | null = null;
  const buildSelfState = (playerId: string): PrivatePlayerState | undefined => {
    const cached = selfStateCache?.get(playerId);
    if (cached) return cached;
    const idx = playerIndexById.get(playerId);
    if (idx !== undefined) {
      const meta = playerMetaByIndex[idx]!;
      const hand = playerHandsByIndex[idx] ?? EMPTY_CARDS;
      const built: PrivatePlayerState = meta.drawnCardId
        ? { id: playerId, role: "player", hand, resumeToken: meta.resumeToken, drawnCardId: meta.drawnCardId }
        : { id: playerId, role: "player", hand, resumeToken: meta.resumeToken };
      (selfStateCache ??= new Map()).set(playerId, built);
      return built;
    }
    const role = viewerRolesById.get(playerId);
    if (role) {
      const built: PrivatePlayerState = { id: playerId, role, hand: EMPTY_CARDS };
      (selfStateCache ??= new Map()).set(playerId, built);
      return built;
    }
    return undefined;
  };

  const sharedPendingChaosBase = state.pendingChaos ? buildSharedPendingChaosBase(state, state.pendingChaos) : undefined;
  const pendingChaosChooserId = state.pendingChaos?.chooserId;
  const pendingChaosTargetId = state.pendingChaos?.targetId;
  const pendingChaosTargetIdx = pendingChaosChooserId && pendingChaosTargetId ? playerIndexById.get(pendingChaosTargetId) : undefined;
  const pendingChaosTargetCards = pendingChaosTargetIdx !== undefined ? playerHandsByIndex[pendingChaosTargetIdx] : undefined;

  const sharedPendingDrawOther = state.pendingDraw ? publicPendingDraw(state, state.pendingDraw, undefined) : undefined;
  const pendingDrawPlayerId = state.pendingDraw?.playerId;
  const pendingDrawSelf = state.pendingDraw ? publicPendingDraw(state, state.pendingDraw, pendingDrawPlayerId) : undefined;

  const sharedBase: Omit<GameSnapshot, "players" | "self" | "pendingChaos" | "pendingDraw"> = {
    seq: state.seq,
    serverNow,
    code: state.code,
    phase: state.phase,
    settings: state.settings,
    viewers,
    direction: state.direction,
    roundNumber: state.roundNumber,
    drawPileCount,
    actionLog,
    presentationEvents
  };
  if (frameId > 0) sharedBase.frameId = frameId;
  if (publicDiscardTop) sharedBase.discardTop = publicDiscardTop;
  if (state.activeColor) sharedBase.activeColor = state.activeColor;
  if (currentPlayerId) sharedBase.currentPlayerId = currentPlayerId;
  if (state.turnDeadline) sharedBase.turnDeadline = state.turnDeadline;
  if (state.pendingChallenge) sharedBase.pendingChallenge = withoutVerdict(state.pendingChallenge);
  if (state.pendingStack) sharedBase.pendingStack = withoutVerdict(state.pendingStack);
  if (state.pendingHandSwap) sharedBase.pendingHandSwap = { ...state.pendingHandSwap };
  if (publicBatch) sharedBase.pendingBatchPlay = publicBatch;
  if (roundDeal) sharedBase.roundDeal = roundDeal;
  if (state.flipSide) sharedBase.flipSide = state.flipSide;
  if (drawPileBack) sharedBase.drawPileBack = drawPileBack;
  if (state.pendingFlip) sharedBase.pendingFlip = { ...state.pendingFlip };
  if (state.pauseReason) sharedBase.pauseReason = state.pauseReason;
  if (state.lastStandPlacements) sharedBase.lastStandPlacements = state.lastStandPlacements;
  if (oneWindow) sharedBase.oneWindow = oneWindow;
  if (state.roundWinnerId) sharedBase.roundWinnerId = state.roundWinnerId;
  if (state.gameWinnerId) sharedBase.gameWinnerId = state.gameWinnerId;
  if (state.roundScore) sharedBase.roundScore = state.roundScore;

  return {
    frameId,
    serverNow,
    phase: state.phase,
    sharedBase,
    basePlayers,
    playersWithAllOpposite,
    oppositeHandsByIndex,
    oppositeModeTag,
    hasOppositeHands,
    playerById,
    playerIndexById,
    viewerById,
    playerHandsByIndex,
    playerMetaByIndex,
    viewerRolesById,
    buildSelfState,
    ...(sharedPendingChaosBase ? { sharedPendingChaosBase } : {}),
    ...(pendingChaosChooserId ? { pendingChaosChooserId } : {}),
    ...(pendingChaosTargetId ? { pendingChaosTargetId } : {}),
    ...(pendingChaosTargetCards ? { pendingChaosTargetCards } : {}),
    ...(sharedPendingDrawOther ? { sharedPendingDrawOther } : {}),
    ...(pendingDrawPlayerId ? { pendingDrawPlayerId } : {}),
    ...(pendingDrawSelf ? { pendingDrawSelf } : {}),
    lastLogSeq,
    lastPresSeq,
    settingsRef: state.settings,
    viewers
  };
}

export function buildFullSnapshotFromFrame(frame: BroadcastFrame, playerId?: string): GameSnapshot {
  const selfIdx = playerId ? frame.playerIndexById.get(playerId) : undefined;
  let players = frame.playersWithAllOpposite;
  if (frame.hasOppositeHands && selfIdx !== undefined) {
    players = frame.playersWithAllOpposite.slice();
    players[selfIdx] = frame.basePlayers[selfIdx]!;
  }

  const snapshot: GameSnapshot = {
    ...frame.sharedBase,
    players
  };

  const selfState = playerId ? frame.buildSelfState(playerId) : undefined;
  if (selfState) {
    snapshot.self = selfState;
  }

  if (frame.sharedPendingChaosBase) {
    if (playerId && playerId === frame.pendingChaosChooserId && frame.pendingChaosTargetId) {
      const target = frame.playerById.get(frame.pendingChaosTargetId);
      snapshot.pendingChaos = target
        ? { ...frame.sharedPendingChaosBase, selectableCards: target.hand.map(chaosSelectableCard) }
        : frame.sharedPendingChaosBase;
    } else {
      snapshot.pendingChaos = frame.sharedPendingChaosBase;
    }
  }

  if (frame.sharedPendingDrawOther) {
    snapshot.pendingDraw =
      playerId && playerId === frame.pendingDrawPlayerId && frame.pendingDrawSelf
        ? frame.pendingDrawSelf
        : frame.sharedPendingDrawOther;
  }

  return snapshot;
}

function stripOppositeFromPatch(patch: PlayerDelta): PlayerDelta | null {
  const out: PlayerDelta = { id: patch.id };
  let hasOther = false;
  if (patch.nickname !== undefined) { out.nickname = patch.nickname; hasOther = true; }
  if (patch.avatarId !== undefined) { out.avatarId = patch.avatarId; hasOther = true; }
  if (patch.seat !== undefined) { out.seat = patch.seat; hasOther = true; }
  if (patch.cardCount !== undefined) { out.cardCount = patch.cardCount; hasOther = true; }
  if (patch.score !== undefined) { out.score = patch.score; hasOther = true; }
  if (patch.connected !== undefined) { out.connected = patch.connected; hasOther = true; }
  if (patch.away !== undefined) { out.away = patch.away; hasOther = true; }
  if (patch.isHost !== undefined) { out.isHost = patch.isHost; hasOther = true; }
  if (patch.ready !== undefined) { out.ready = patch.ready; hasOther = true; }
  if (patch.calledOne !== undefined) { out.calledOne = patch.calledOne; hasOther = true; }
  if (patch.autoPlay !== undefined) { out.autoPlay = patch.autoPlay; hasOther = true; }
  if (patch.missedDisconnectedTurns !== undefined) { out.missedDisconnectedTurns = patch.missedDisconnectedTurns; hasOther = true; }
  if (patch.ping !== undefined) { out.ping = patch.ping; hasOther = true; }
  if (patch.finishedRank !== undefined) { out.finishedRank = patch.finishedRank; hasOther = true; }
  if (patch.chaosBusted !== undefined) { out.chaosBusted = patch.chaosBusted; hasOther = true; }
  if (patch.team !== undefined) { out.team = patch.team; hasOther = true; }
  return hasOther ? out : null;
}

export function createDeltaBroadcaster(prevFrame: BroadcastFrame | null, nextFrame: BroadcastFrame): DeltaBroadcastBatch {
  const fullSnapshotFor = (playerId?: string): GameSnapshot => buildFullSnapshotFromFrame(nextFrame, playerId);

  if (!prevFrame || prevFrame.frameId <= 0 || nextFrame.frameId <= 0) {
    return {
      frame: nextFrame,
      sharedDelta: null,
      canUseSharedDelta: () => false,
      deltaFor: () => null,
      fullSnapshotFor
    };
  }

  const delta: GameSnapshotDelta = {
    baseFrameId: prevFrame.frameId,
    frameId: nextFrame.frameId,
    seq: nextFrame.sharedBase.seq,
    serverNow: nextFrame.serverNow
  };

  const prevBase = prevFrame.sharedBase;
  const nextBase = nextFrame.sharedBase;

  if (prevBase.phase !== nextBase.phase) delta.phase = nextBase.phase;
  if (prevFrame.settingsRef !== nextFrame.settingsRef && !deepEqual(prevBase.settings, nextBase.settings)) {
    delta.settings = nextBase.settings;
  }
  if (!sameViewers(prevFrame.viewers, nextFrame.viewers)) delta.viewers = nextBase.viewers;
  if (prevBase.direction !== nextBase.direction) delta.direction = nextBase.direction;
  if (prevBase.roundNumber !== nextBase.roundNumber) delta.roundNumber = nextBase.roundNumber;
  if (prevBase.drawPileCount !== nextBase.drawPileCount) delta.drawPileCount = nextBase.drawPileCount;

  if (prevBase.discardTop !== nextBase.discardTop && (!prevBase.discardTop || !nextBase.discardTop || !sameCard(prevBase.discardTop, nextBase.discardTop))) {
    delta.discardTop = nextBase.discardTop ?? null;
  }
  if (prevBase.activeColor !== nextBase.activeColor) delta.activeColor = nextBase.activeColor ?? null;
  if (prevBase.currentPlayerId !== nextBase.currentPlayerId) delta.currentPlayerId = nextBase.currentPlayerId ?? null;
  if (prevBase.turnDeadline !== nextBase.turnDeadline) delta.turnDeadline = nextBase.turnDeadline ?? null;
  if (prevBase.pendingChallenge !== nextBase.pendingChallenge && !deepEqual(prevBase.pendingChallenge, nextBase.pendingChallenge)) {
    delta.pendingChallenge = nextBase.pendingChallenge ?? null;
  }
  if (prevBase.pendingStack !== nextBase.pendingStack && !deepEqual(prevBase.pendingStack, nextBase.pendingStack)) {
    delta.pendingStack = nextBase.pendingStack ?? null;
  }
  if (prevBase.pendingHandSwap !== nextBase.pendingHandSwap && !deepEqual(prevBase.pendingHandSwap, nextBase.pendingHandSwap)) {
    delta.pendingHandSwap = nextBase.pendingHandSwap ?? null;
  }
  if (prevBase.pendingBatchPlay !== nextBase.pendingBatchPlay && !deepEqual(prevBase.pendingBatchPlay, nextBase.pendingBatchPlay)) {
    delta.pendingBatchPlay = nextBase.pendingBatchPlay ?? null;
  }
  if (prevBase.flipSide !== nextBase.flipSide) delta.flipSide = nextBase.flipSide ?? null;
  if (prevBase.pendingFlip !== nextBase.pendingFlip && !deepEqual(prevBase.pendingFlip, nextBase.pendingFlip)) {
    delta.pendingFlip = nextBase.pendingFlip ?? null;
  }
  if (prevBase.roundDeal !== nextBase.roundDeal && !deepEqual(prevBase.roundDeal, nextBase.roundDeal)) {
    delta.roundDeal = nextBase.roundDeal ?? null;
  }
  if (prevBase.pauseReason !== nextBase.pauseReason) delta.pauseReason = nextBase.pauseReason ?? null;
  if (!sameOneWindow(prevBase.oneWindow, nextBase.oneWindow)) delta.oneWindow = nextBase.oneWindow ?? null;
  if (prevBase.drawPileBack !== nextBase.drawPileBack && (!prevBase.drawPileBack || !nextBase.drawPileBack || !sameOppositeFace(prevBase.drawPileBack, nextBase.drawPileBack))) {
    delta.drawPileBack = nextBase.drawPileBack ?? null;
  }
  if (prevBase.roundWinnerId !== nextBase.roundWinnerId) delta.roundWinnerId = nextBase.roundWinnerId ?? null;
  if (prevBase.gameWinnerId !== nextBase.gameWinnerId) delta.gameWinnerId = nextBase.gameWinnerId ?? null;
  if (prevBase.lastStandPlacements !== nextBase.lastStandPlacements && !deepEqual(prevBase.lastStandPlacements, nextBase.lastStandPlacements)) {
    delta.lastStandPlacements = nextBase.lastStandPlacements ?? null;
  }
  if (prevBase.roundScore !== nextBase.roundScore && !deepEqual(prevBase.roundScore, nextBase.roundScore)) {
    delta.roundScore = nextBase.roundScore ?? null;
  }

  // Action log incremental append (scan backwards from tail — usually 1 new entry)
  if (prevFrame.lastLogSeq !== nextFrame.lastLogSeq || prevBase.actionLog.length !== nextBase.actionLog.length) {
    const nextLog = nextBase.actionLog;
    let firstNew = nextLog.length;
    for (let i = nextLog.length - 1; i >= 0; i -= 1) {
      if (nextLog[i]!.seq <= prevFrame.lastLogSeq) break;
      firstNew = i;
    }
    const newCount = nextLog.length - firstNew;
    if (
      newCount > 0 &&
      nextLog.length <= 30 &&
      (prevBase.actionLog.length === 0 || nextLog[0]!.seq <= prevFrame.lastLogSeq || newCount === nextLog.length)
    ) {
      delta.actionLogAppend = firstNew === 0 ? nextLog : nextLog.slice(firstNew);
    } else if (!deepEqual(prevBase.actionLog, nextLog)) {
      delta.actionLogReplace = nextLog;
    }
  }

  // Presentation events incremental append (scan backwards from tail)
  const prevPres = prevBase.presentationEvents ?? [];
  const nextPres = nextBase.presentationEvents ?? [];
  if (prevFrame.lastPresSeq !== nextFrame.lastPresSeq || prevPres.length !== nextPres.length) {
    let firstNew = nextPres.length;
    for (let i = nextPres.length - 1; i >= 0; i -= 1) {
      if (nextPres[i]!.seq <= prevFrame.lastPresSeq) break;
      firstNew = i;
    }
    const newCount = nextPres.length - firstNew;
    if (
      newCount > 0 &&
      nextPres.length <= PRESENTATION_EVENT_HISTORY &&
      (prevPres.length === 0 || nextPres[0]!.seq <= prevFrame.lastPresSeq || newCount === nextPres.length)
    ) {
      delta.presentationEventsAppend = firstNew === 0 ? nextPres : nextPres.slice(firstNew);
    } else if (!deepEqual(prevPres, nextPres)) {
      delta.presentationEventsReplace = nextPres;
    }
  }

  // Shared pendingChaos / pendingDraw diffs (for non-chooser / non-drawer clients)
  const chaosBaseChanged =
    prevFrame.sharedPendingChaosBase !== nextFrame.sharedPendingChaosBase &&
    !deepEqual(prevFrame.sharedPendingChaosBase, nextFrame.sharedPendingChaosBase);
  if (chaosBaseChanged) {
    delta.pendingChaos = nextFrame.sharedPendingChaosBase ?? null;
  }
  const drawOtherChanged =
    prevFrame.sharedPendingDrawOther !== nextFrame.sharedPendingDrawOther &&
    !deepEqual(prevFrame.sharedPendingDrawOther, nextFrame.sharedPendingDrawOther);
  if (drawOtherChanged) {
    delta.pendingDraw = nextFrame.sharedPendingDrawOther ?? null;
  }

  // Players diff: O(1) roster check + bitmask tracking (zero Set allocations for <=30 players)
  const playerCount = nextFrame.basePlayers.length;
  const sameRoster =
    prevFrame.playerIndexById === nextFrame.playerIndexById ||
    (prevFrame.basePlayers.length === playerCount &&
      prevFrame.basePlayers.every((p, i) => p.id === nextFrame.basePlayers[i]!.id));

  let oppositeChangedMask = 0;
  let selfChangedMask = 0;
  let personalizedMask = 0;
  let extraPersonalizedIds: Set<string> | null = null;
  let extraSelfChangedIds: Set<string> | null = null;
  let extraOppositeChangedIds: Set<string> | null = null;
  let rosterReplacedWithOpposite = false;

  const markPersonalized = (id: string, idx?: number): void => {
    const resolved = idx !== undefined ? idx : nextFrame.playerIndexById.get(id);
    if (resolved !== undefined && resolved < 30) {
      personalizedMask |= 1 << resolved;
    } else {
      (extraPersonalizedIds ??= new Set()).add(id);
    }
  };

  if (!sameRoster) {
    delta.players = nextFrame.playersWithAllOpposite;
    rosterReplacedWithOpposite = nextFrame.hasOppositeHands;
  } else {
    let patches: PlayerDelta[] | null = null;
    for (let i = 0; i < playerCount; i += 1) {
      const prevP = prevFrame.basePlayers[i]!;
      const nextP = nextFrame.basePlayers[i]!;
      const prevOpp = prevFrame.oppositeHandsByIndex[i];
      const nextOpp = nextFrame.oppositeHandsByIndex[i];
      if (prevP === nextP && prevOpp === nextOpp) continue;

      const patch: PlayerDelta = { id: nextP.id };
      let dirty = false;

      if (prevP !== nextP) {
        if (prevP.nickname !== nextP.nickname) { patch.nickname = nextP.nickname; dirty = true; }
        if (prevP.avatarId !== nextP.avatarId) { patch.avatarId = nextP.avatarId; dirty = true; }
        if (prevP.seat !== nextP.seat) { patch.seat = nextP.seat; dirty = true; }
        if (prevP.cardCount !== nextP.cardCount) { patch.cardCount = nextP.cardCount; dirty = true; }
        if (prevP.score !== nextP.score) { patch.score = nextP.score; dirty = true; }
        if (prevP.connected !== nextP.connected) { patch.connected = nextP.connected; dirty = true; }
        if (prevP.away !== nextP.away) { patch.away = nextP.away; dirty = true; }
        if (prevP.isHost !== nextP.isHost) { patch.isHost = nextP.isHost; dirty = true; }
        if (prevP.ready !== nextP.ready) { patch.ready = nextP.ready; dirty = true; }
        if (prevP.calledOne !== nextP.calledOne) { patch.calledOne = nextP.calledOne; dirty = true; }
        if (prevP.autoPlay !== nextP.autoPlay) { patch.autoPlay = nextP.autoPlay; dirty = true; }
        if (prevP.missedDisconnectedTurns !== nextP.missedDisconnectedTurns) {
          patch.missedDisconnectedTurns = nextP.missedDisconnectedTurns;
          dirty = true;
        }
        if (prevP.ping !== nextP.ping) { patch.ping = nextP.ping; dirty = true; }
        if (prevP.finishedRank !== nextP.finishedRank) {
          patch.finishedRank = nextP.finishedRank ?? null;
          dirty = true;
        }
        if (prevP.chaosBusted !== nextP.chaosBusted) {
          patch.chaosBusted = nextP.chaosBusted ?? null;
          dirty = true;
        }
        if (prevP.team !== nextP.team) {
          patch.team = nextP.team ?? null;
          dirty = true;
        }
      }

      if (prevOpp !== nextOpp) {
        if (nextOpp === undefined) {
          patch.oppositeHand = null;
          dirty = true;
        } else if (prevOpp === undefined) {
          patch.oppositeHand = nextOpp;
          if (i < 30) { oppositeChangedMask |= 1 << i; personalizedMask |= 1 << i; }
          else { (extraOppositeChangedIds ??= new Set()).add(nextP.id); (extraPersonalizedIds ??= new Set()).add(nextP.id); }
          dirty = true;
        } else {
          const cardPatch = computeOppositeHandPatch(prevOpp, nextOpp);
          if (cardPatch === null) {
            patch.oppositeHand = nextOpp;
            if (i < 30) { oppositeChangedMask |= 1 << i; personalizedMask |= 1 << i; }
            else { (extraOppositeChangedIds ??= new Set()).add(nextP.id); (extraPersonalizedIds ??= new Set()).add(nextP.id); }
            dirty = true;
          } else if (cardPatch.remove || cardPatch.add) {
            patch.oppositeHandPatch = cardPatch;
            if (i < 30) { oppositeChangedMask |= 1 << i; personalizedMask |= 1 << i; }
            else { (extraOppositeChangedIds ??= new Set()).add(nextP.id); (extraPersonalizedIds ??= new Set()).add(nextP.id); }
            dirty = true;
          }
        }
      }

      if (dirty) {
        (patches ??= []).push(patch);
      }
    }
    if (patches !== null) {
      delta.playerPatches = patches;
    }
  }

  for (let i = 0; i < playerCount; i += 1) {
    const id = nextFrame.basePlayers[i]!.id;
    const prevIdx = sameRoster ? i : prevFrame.playerIndexById.get(id);
    const nextMeta = nextFrame.playerMetaByIndex[i]!;
    const prevMeta = prevIdx !== undefined ? prevFrame.playerMetaByIndex[prevIdx] : undefined;
    const prevHand = prevIdx !== undefined ? prevFrame.playerHandsByIndex[prevIdx] : undefined;
    const nextHand = nextFrame.playerHandsByIndex[i]!;
    if (prevMeta !== nextMeta || prevHand !== nextHand) {
      if (i < 30) {
        selfChangedMask |= 1 << i;
        personalizedMask |= 1 << i;
      } else {
        (extraSelfChangedIds ??= new Set()).add(id);
        (extraPersonalizedIds ??= new Set()).add(id);
      }
    }
  }

  if (!sameRoster) {
    for (let i = 0; i < prevFrame.basePlayers.length; i += 1) {
      const id = prevFrame.basePlayers[i]!.id;
      if (!nextFrame.playerIndexById.has(id) && !nextFrame.viewerRolesById.has(id)) {
        (extraSelfChangedIds ??= new Set()).add(id);
        (extraPersonalizedIds ??= new Set()).add(id);
      }
    }
  }

  if (prevFrame.viewerRolesById !== nextFrame.viewerRolesById) {
    for (const [id, nextRole] of nextFrame.viewerRolesById) {
      if (prevFrame.viewerRolesById.get(id) !== nextRole || prevFrame.playerIndexById.has(id)) {
        (extraSelfChangedIds ??= new Set()).add(id);
        (extraPersonalizedIds ??= new Set()).add(id);
      }
    }
    for (const id of prevFrame.viewerRolesById.keys()) {
      if (!nextFrame.viewerRolesById.has(id) && !nextFrame.playerIndexById.has(id)) {
        (extraSelfChangedIds ??= new Set()).add(id);
        (extraPersonalizedIds ??= new Set()).add(id);
      }
    }
  }

  if (rosterReplacedWithOpposite) {
    if (playerCount <= 30) {
      personalizedMask |= (1 << playerCount) - 1;
    } else {
      for (let i = 0; i < playerCount; i += 1) markPersonalized(nextFrame.basePlayers[i]!.id, i);
    }
  }

  if (
    chaosBaseChanged ||
    prevFrame.pendingChaosChooserId !== nextFrame.pendingChaosChooserId ||
    prevFrame.pendingChaosTargetId !== nextFrame.pendingChaosTargetId ||
    prevFrame.pendingChaosTargetCards !== nextFrame.pendingChaosTargetCards
  ) {
    if (prevFrame.pendingChaosChooserId) markPersonalized(prevFrame.pendingChaosChooserId);
    if (nextFrame.pendingChaosChooserId) markPersonalized(nextFrame.pendingChaosChooserId);
  }
  if (
    drawOtherChanged ||
    prevFrame.pendingDrawPlayerId !== nextFrame.pendingDrawPlayerId ||
    (prevFrame.pendingDrawSelf !== nextFrame.pendingDrawSelf && !deepEqual(prevFrame.pendingDrawSelf, nextFrame.pendingDrawSelf))
  ) {
    if (prevFrame.pendingDrawPlayerId) markPersonalized(prevFrame.pendingDrawPlayerId);
    if (nextFrame.pendingDrawPlayerId) markPersonalized(nextFrame.pendingDrawPlayerId);
  }

  const isPersonalized = (playerId: string): boolean => {
    const idx = nextFrame.playerIndexById.get(playerId);
    if (idx !== undefined && idx < 30 && (personalizedMask & (1 << idx)) !== 0) return true;
    return extraPersonalizedIds !== null && extraPersonalizedIds.has(playerId);
  };

  const canUseSharedDelta = (playerId?: string): boolean => !playerId || !isPersonalized(playerId);

  const deltaFor = (playerId?: string): GameSnapshotDelta => {
    if (!playerId || !isPersonalized(playerId)) {
      return delta;
    }

    const custom: GameSnapshotDelta = { ...delta };

    const selfIdx = nextFrame.playerIndexById.get(playerId);
    const hasOppChange =
      (selfIdx !== undefined && selfIdx < 30 && (oppositeChangedMask & (1 << selfIdx)) !== 0) ||
      (extraOppositeChangedIds !== null && extraOppositeChangedIds.has(playerId));

    if (rosterReplacedWithOpposite && selfIdx !== undefined) {
      const players = nextFrame.playersWithAllOpposite.slice();
      players[selfIdx] = nextFrame.basePlayers[selfIdx]!;
      custom.players = players;
    } else if (delta.playerPatches && hasOppChange) {
      const filtered: PlayerDelta[] = [];
      for (let i = 0; i < delta.playerPatches.length; i += 1) {
        const patch = delta.playerPatches[i]!;
        if (patch.id !== playerId) {
          filtered.push(patch);
          continue;
        }
        const stripped = stripOppositeFromPatch(patch);
        if (stripped !== null) {
          filtered.push(stripped);
        }
      }
      if (filtered.length > 0) {
        custom.playerPatches = filtered;
      } else {
        delete custom.playerPatches;
      }
    }

    const hasSelfChange =
      (selfIdx !== undefined && selfIdx < 30 && (selfChangedMask & (1 << selfIdx)) !== 0) ||
      (extraSelfChangedIds !== null && extraSelfChangedIds.has(playerId));

    if (hasSelfChange) {
      const prevIdx = sameRoster ? selfIdx : prevFrame.playerIndexById.get(playerId);
      const prevMeta = prevIdx !== undefined ? prevFrame.playerMetaByIndex[prevIdx] : undefined;
      const nextMeta = selfIdx !== undefined ? nextFrame.playerMetaByIndex[selfIdx] : undefined;
      const prevHand = prevIdx !== undefined ? prevFrame.playerHandsByIndex[prevIdx] : undefined;
      const nextHand = selfIdx !== undefined ? nextFrame.playerHandsByIndex[selfIdx] : undefined;
      if (
        prevMeta &&
        nextMeta &&
        !prevMeta.dealing &&
        !nextMeta.dealing &&
        prevMeta.resumeToken === nextMeta.resumeToken &&
        prevHand &&
        nextHand
      ) {
        const handPatch = computeSelfHandPatch(prevHand, nextHand, prevMeta.drawnCardId, nextMeta.drawnCardId);
        if (handPatch) {
          custom.selfHandPatch = handPatch;
        } else {
          custom.self = nextFrame.buildSelfState(playerId) ?? null;
        }
      } else {
        custom.self = nextFrame.buildSelfState(playerId) ?? null;
      }
    }

    const wasChooser = prevFrame.pendingChaosChooserId === playerId;
    const isChooser = nextFrame.pendingChaosChooserId === playerId;
    if (wasChooser || isChooser) {
      if (!nextFrame.sharedPendingChaosBase) {
        custom.pendingChaos = null;
      } else if (isChooser && nextFrame.pendingChaosTargetId) {
        const target = nextFrame.playerById.get(nextFrame.pendingChaosTargetId);
        const selectableChanged =
          !wasChooser ||
          chaosBaseChanged ||
          prevFrame.pendingChaosTargetId !== nextFrame.pendingChaosTargetId ||
          prevFrame.pendingChaosTargetCards !== nextFrame.pendingChaosTargetCards;
        if (selectableChanged) {
          custom.pendingChaos = target
            ? { ...nextFrame.sharedPendingChaosBase, selectableCards: target.hand.map(chaosSelectableCard) }
            : nextFrame.sharedPendingChaosBase;
        } else {
          delete custom.pendingChaos;
        }
      } else if (wasChooser) {
        custom.pendingChaos = nextFrame.sharedPendingChaosBase;
      }
    }

    const wasDrawer = prevFrame.pendingDrawPlayerId === playerId;
    const isDrawer = nextFrame.pendingDrawPlayerId === playerId;
    if (wasDrawer || isDrawer) {
      const prevDrawForSelf = wasDrawer ? prevFrame.pendingDrawSelf : prevFrame.sharedPendingDrawOther;
      const nextDrawForSelf = isDrawer ? nextFrame.pendingDrawSelf : nextFrame.sharedPendingDrawOther;
      if (deepEqual(prevDrawForSelf, nextDrawForSelf)) {
        delete custom.pendingDraw;
      } else {
        custom.pendingDraw = nextDrawForSelf ?? null;
      }
    }

    return custom;
  };

  return {
    frame: nextFrame,
    sharedDelta: delta,
    canUseSharedDelta,
    deltaFor,
    fullSnapshotFor
  };
}

export function createSnapshotBroadcaster(state: GameStateInternal): (playerId?: string) => GameSnapshot {
  const frame = captureBroadcastFrame(state, 0);
  return (playerId?: string): GameSnapshot => buildFullSnapshotFromFrame(frame, playerId);
}

export function snapshotFor(state: GameStateInternal, playerId?: string): GameSnapshot {
  return buildFullSnapshotFromFrame(captureBroadcastFrame(state, 0), playerId);
}

function findPlayerFast(state: GameStateInternal, id: string): PlayerState | undefined {
  const players = state.players;
  for (let i = 0; i < players.length; i += 1) {
    const p = players[i]!;
    if (p.id === id) return p;
  }
  return undefined;
}

function findPlayerBySeatFast(state: GameStateInternal, seat: number): PlayerState | undefined {
  const players = state.players;
  const direct = players[seat];
  if (direct && direct.seat === seat) return direct;
  for (let i = 0; i < players.length; i += 1) {
    const p = players[i]!;
    if (p.seat === seat) return p;
  }
  return undefined;
}

// Compute the exact timestamp when the room next needs tickGame() to run.
// Returns null when the room is completely idle (lobby, paused, roundEnd, gameEnd),
// letting GameRoom sleep with zero timer wakeups instead of polling at 10 Hz.
export function nextWakeAt(state: GameStateInternal, now = Date.now()): number | null {
  const phase = state.phase;
  if (phase === "lobby" || phase === "roundEnd" || phase === "gameEnd") {
    return null;
  }

  if (phase === "dealing") {
    const deal = state.roundDeal;
    if (!deal) return null;
    const event = deal.event;
    if (!event) {
      return deal.inactivityDeadline ?? null;
    }
    let earliest = event.resolvesAt;
    if (event.kind === "deal" && state.dealQueue && state.dealQueue.nextIndex < state.dealQueue.cards.length) {
      const nextLand = event.startsAt + state.dealQueue.nextIndex * event.cardIntervalMs + DEAL_FLIGHT_DURATION_MS;
      if (nextLand < earliest) earliest = nextLand;
    }
    return earliest;
  }

  if (state.pauseReason) {
    return null;
  }

  // Zero-allocation fast path for steady-state human turns (95%+ of calls).
  if (
    !state.pendingBatchPlay &&
    !state.pendingFlip &&
    !state.pendingDraw &&
    !state.pendingChaos &&
    !state.pendingHandSwap &&
    !state.pendingOneCall &&
    !state.oneWindow &&
    !state.pendingChallenge &&
    !state.pendingStack
  ) {
    const active = findPlayerBySeatFast(state, state.currentSeat);
    if (!active || !isAutoControllable(state, active)) {
      return state.turnDeadline ?? null;
    }
    const autoAt = state.autoPlayPendingAt !== undefined ? state.autoPlayPendingAt + AUTO_ACTION_DELAY_MS : now;
    const deadline = state.turnDeadline;
    return deadline !== undefined && deadline < autoAt ? deadline : autoAt;
  }

  let earliest = Number.POSITIVE_INFINITY;
  if (state.pendingBatchPlay && state.pendingBatchPlay.resolvesAt < earliest) earliest = state.pendingBatchPlay.resolvesAt;
  if (state.pendingFlip && state.pendingFlip.resolvesAt < earliest) earliest = state.pendingFlip.resolvesAt;
  if (state.pendingHandSwap && state.pendingHandSwap.resolvesAt < earliest) earliest = state.pendingHandSwap.resolvesAt;

  if (state.pendingChaos) {
    const chaos = state.pendingChaos;
    // Nuke countdown holds detonation while a draw/batch/flip is mid-flight; do not spin at 100 Hz on a past deadline.
    const heldNuke =
      chaos.kind === "nuke" &&
      chaos.phase === "countdown" &&
      Boolean(state.pendingDraw || state.pendingBatchPlay || state.pendingFlip);
    if (!heldNuke) {
      const ts =
        chaos.kind === "nuke" && chaos.phase === "countdown"
          ? chaos.countdownEndsAt
          : chaos.phase === "autoplay"
            ? (chaos.nextAutoAt ?? now)
            : chaos.resolvesAt;
      if (ts !== undefined && ts < earliest) earliest = ts;
    }
  }

  if (state.pendingDraw) {
    const draw = state.pendingDraw;
    if (draw.settlesAt !== undefined) {
      if (draw.settlesAt < earliest) earliest = draw.settlesAt;
    } else if (draw.reveal) {
      if (draw.reveal.resolvesAt < earliest) earliest = draw.reveal.resolvesAt;
    } else if (draw.mode === "auto") {
      return now;
    } else {
      const target = findPlayerFast(state, draw.playerId);
      if (target && (!target.connected || target.away)) {
        return now;
      }
      if (draw.deadline !== undefined && draw.deadline < earliest) earliest = draw.deadline;
    }
  }

  if (state.pendingOneCall && state.pendingOneCall.resolvesAt < earliest) earliest = state.pendingOneCall.resolvesAt;

  if (state.oneWindow) {
    if (state.pendingOneCatch) {
      if (state.pendingOneCatch.resolvesAt < earliest) earliest = state.pendingOneCatch.resolvesAt;
    } else if (state.pendingOneCall?.playerId !== state.oneWindow.playerId) {
      if (botOneActionDue(state, Number.POSITIVE_INFINITY) && state.botOnePlan!.at < earliest) earliest = state.botOnePlan!.at;
      const exp = state.oneWindow.deadline + 1;
      if (exp < earliest) earliest = exp;
    }
    if (state.settings.absentPlayerAction === "autoplay" && state.settings.autoPlayCallOne) {
      const owner = findPlayerFast(state, state.oneWindow.playerId);
      if (owner && isAutoControllable(state, owner) && !owner.calledOne && owner.hand.length === 1) {
        if (state.oneWindow.opensAt < earliest) earliest = state.oneWindow.opensAt;
      }
    }
  }

  const actionsBlocked =
    Boolean(state.pendingBatchPlay) ||
    Boolean(state.pendingFlip) ||
    Boolean(state.pendingDraw) ||
    Boolean(state.pendingOneCall) ||
    effectBlocksActions(state) ||
    Boolean(state.oneWindow);

  if (!actionsBlocked && state.turnDeadline !== undefined && state.turnDeadline < earliest) {
    earliest = state.turnDeadline;
  }

  if (!actionsBlocked) {
    if (state.pendingChallenge) {
      const challenger = findPlayerFast(state, state.pendingChallenge.challengerId);
      if (challenger && isAutoControllable(state, challenger)) {
        const ts = state.autoPlayPendingAt !== undefined ? state.autoPlayPendingAt + AUTO_ACTION_DELAY_MS : now;
        if (ts < earliest) earliest = ts;
      }
    } else if (state.pendingStack) {
      const target = findPlayerFast(state, state.pendingStack.targetPlayerId);
      if (target && (!state.pendingStack.challengeable && !canPlayerAnswerStack(state, target, state.pendingStack))) {
        return now;
      }
      if (target && isAutoControllable(state, target)) {
        const ts = state.autoPlayPendingAt !== undefined ? state.autoPlayPendingAt + AUTO_ACTION_DELAY_MS : now;
        if (ts < earliest) earliest = ts;
      }
    } else {
      const active = findPlayerBySeatFast(state, state.currentSeat);
      if (active && isAutoControllable(state, active)) {
        const ts = state.autoPlayPendingAt !== undefined ? state.autoPlayPendingAt + AUTO_ACTION_DELAY_MS : now;
        if (ts < earliest) earliest = ts;
      }
    }
  }

  return Number.isFinite(earliest) ? earliest : null;
}

// Fast-path room ticker: avoids sorting/allocating across idle lobby rooms or
// steady-state human turns while keeping identical semantics to running every
// resolver sequentially.
export function tickGame(state: GameStateInternal, now = Date.now()): boolean {
  const phase = state.phase;
  if (phase === "lobby" || phase === "roundEnd" || phase === "gameEnd") {
    return false;
  }

  if (phase === "dealing") {
    return resolveRoundDeal(state);
  }

  // Ultra-fast path: steady-state human turn with live deadline and zero pending effects.
  if (
    !state.pauseReason &&
    !state.pendingBatchPlay &&
    !state.pendingChaos &&
    !state.pendingHandSwap &&
    !state.pendingFlip &&
    !state.pendingDraw &&
    !state.pendingOneCall &&
    !state.oneWindow &&
    !state.pendingChallenge &&
    !state.pendingStack &&
    state.turnDeadline !== undefined &&
    now < state.turnDeadline
  ) {
    const active = findPlayerBySeatFast(state, state.currentSeat);
    if (active && !active.isBot && active.connected && !active.away && !active.finishedRank) {
      const players = state.players;
      let availableCount = 0;
      for (let i = 0; i < players.length; i += 1) {
        const player = players[i]!;
        if (player.connected && !player.away && !player.finishedRank) {
          availableCount += 1;
          if (availableCount >= 2) {
            return false;
          }
        }
      }
    }
  }

  let changed = false;

  if (state.pendingBatchPlay && now >= state.pendingBatchPlay.resolvesAt) {
    if (resolvePendingBatchPlay(state)) changed = true;
  }
  if (state.pendingChaos) {
    if (resolvePendingChaos(state)) changed = true;
  }
  if (state.pendingHandSwap) {
    if (resolvePendingHandSwap(state)) changed = true;
  }
  if (state.pendingFlip && now >= state.pendingFlip.resolvesAt) {
    if (resolvePendingFlip(state)) changed = true;
  }
  if (state.pendingDraw) {
    if (resolvePendingDraw(state)) changed = true;
  }
  if (state.pendingOneCall && now >= state.pendingOneCall.resolvesAt) {
    if (resolvePendingOneCall(state)) changed = true;
  }
  if (state.pendingOneCatch && now >= state.pendingOneCatch.resolvesAt) {
    if (resolvePendingOneCatch(state)) changed = true;
  }
  if (botOneActionDue(state, now)) {
    playBotOnePlan(state);
    changed = true;
  }
  if (state.oneWindow && now > state.oneWindow.deadline) {
    if (expireOneWindow(state)) changed = true;
  }

  if (
    state.phase === "playing" &&
    !state.pauseReason &&
    !state.pendingBatchPlay &&
    !state.pendingFlip &&
    !state.pendingDraw &&
    !state.pendingOneCall &&
    !state.oneWindow &&
    !state.pendingChallenge &&
    !state.pendingStack &&
    !effectBlocksActions(state) &&
    state.turnDeadline !== undefined &&
    now < state.turnDeadline
  ) {
    const active = findPlayerBySeatFast(state, state.currentSeat);
    if (active && !active.isBot && active.connected && !active.away && !active.finishedRank) {
      const players = state.players;
      let availableCount = 0;
      for (let i = 0; i < players.length; i += 1) {
        const player = players[i]!;
        if (player.connected && !player.away && !player.finishedRank) {
          availableCount += 1;
          if (availableCount >= 2) {
            return changed;
          }
        }
      }
    }
  }

  const autoPlayedBeforeTimeout = resolveAutomatedTurns(state);
  const timedOut = handleTurnTimeout(state);
  const autoPlayedAfterTimeout = resolveAutomatedTurns(state);
  return changed || autoPlayedBeforeTimeout || timedOut || autoPlayedAfterTimeout;
}

function botOneActionDue(state: GameStateInternal, now: number): boolean {
  const plan = state.botOnePlan;
  return Boolean(
    plan &&
      state.oneWindow &&
      now >= plan.at &&
      state.phase === "playing" &&
      !state.pauseReason &&
      !state.pendingOneCall &&
      !state.pendingOneCatch &&
      !state.pendingBatchPlay &&
      !state.pendingFlip &&
      !state.pendingDraw &&
      !effectBlocksActions(state)
  );
}

function playBotOnePlan(state: GameStateInternal): void {
  const plan = state.botOnePlan!;
  const ownerId = state.oneWindow!.playerId;
  state.botOnePlan = undefined;
  const bot = findPlayerFast(state, plan.botId);
  // A plan that no longer fits (bot kicked, window past its end) is simply dropped.
  if (!bot || bot.finishedRank || Date.now() > state.oneWindow!.deadline) return;
  if (plan.kind === "call") callOne(state, bot.id, true);
  else catchOne(state, bot.id, ownerId);
}

function planBotOne(state: GameStateInternal, owner: PlayerState, opensAt: number): GameStateInternal["botOnePlan"] {
  const between = ([min, max]: readonly [number, number]): number => opensAt + min + Math.floor(Math.random() * (max - min));
  if (owner.isBot) {
    return { botId: owner.id, kind: "call", at: between(BOT_CALL_DELAY_MS) };
  }
  const catchers = state.players.filter(
    (player) => player.isBot && !player.finishedRank && !(state.settings.teamsEnabled && player.team === owner.team)
  );
  if (catchers.length === 0 || Math.random() >= BOT_CATCH_CHANCE) return undefined;
  const bot = catchers[Math.floor(Math.random() * catchers.length)]!;
  return { botId: bot.id, kind: "catch", at: between(BOT_CATCH_DELAY_MS) };
}

export function ensureCanChat(state: GameStateInternal, playerId: string): PlayerState {
  const player = findPlayer(state, playerId);
  ensurePlayerInteractive(player);
  if (state.phase !== "roundEnd" && state.phase !== "gameEnd") {
    throw new GameError("chat_closed", "Chat opens when the round is over.");
  }
  return player;
}

export function ensureCanEmote(state: GameStateInternal, playerId: string): void {
  ensurePlayerInteractive(findPlayer(state, playerId));
}

export function resolveAutomatedTurns(state: GameStateInternal): boolean {
  const pause = syncPauseState(state);
  if (pause.paused) {
    return pause.changed;
  }

  let changed = false;
  if (state.pendingBatchPlay || state.pendingFlip || state.pendingDraw || effectBlocksActions(state)) {
    return changed;
  }
  // Allow extra iterations beyond one-per-player so a chain of auto turns can
  // also fit the auto-One call and auto-stack steps without stalling a tick.
  const limit = state.players.length * 2 + 5;

  for (let count = 0; count < limit; count += 1) {
    if (state.phase !== "playing" || state.pendingOneCall || state.pendingOneCatch) {
      return changed;
    }

    // Auto-call One for an away/disconnected auto player once their window is
    // open, so they are not left catchable while the bot covers their hand.
    const ow = state.oneWindow;
    if (ow) {
      const owner = state.players.find((item) => item.id === ow.playerId);
      const nowTs = Date.now();
      if (
        owner &&
        state.settings.absentPlayerAction === "autoplay" &&
        state.settings.autoPlayCallOne &&
        isAutoControllable(state, owner) &&
        !owner.calledOne &&
        owner.hand.length === 1 &&
        nowTs >= ow.opensAt &&
        nowTs <= ow.deadline
      ) {
        callOne(state, owner.id, true);
        changed = true;
        continue;
      }
    }

    if (hasActiveOneWindow(state)) {
      return changed;
    }

    const pending = state.pendingChallenge;
    if (pending) {
      const challenger = findPlayer(state, pending.challengerId);
      if (isAutoControllable(state, challenger)) {
        if (!autoActionDelayElapsed(state)) {
          return true;
        }
        resolveChallenge(state, challenger.id, false, true);
        changed = true;
        continue;
      }

      return changed;
    }

    let player = currentPlayer(state);
    if (state.pendingStack) {
      // Invariant: while a stack is pending, the seat belongs to its target —
      // only the target may act, so any drift (e.g. an effect that moved the
      // seat past the target) would deadlock the room. Snap the seat back.
      const stackTarget = state.players.find((item) => item.id === state.pendingStack!.targetPlayerId);
      if (stackTarget && !stackTarget.finishedRank && player.id !== stackTarget.id) {
        state.currentSeat = stackTarget.seat;
        setTurnDeadline(state);
        player = currentPlayer(state);
        changed = true;
      }

      if (settlePendingStackIfUnstackable(state)) {
        changed = true;
        continue;
      }

      if (!isAutoControllable(state, player)) {
        return changed;
      }

      if (!autoActionDelayElapsed(state)) {
        return true;
      }

      const stackCardId = autoPlaysCards(state, player) ? autoStackCardId(state, player, state.pendingStack) : undefined;
      if (stackCardId) {
        const stackCard = player.hand.find((item) => item.id === stackCardId)!;
        const declaredColor = needsDeclaredColor(stackCard) ? chooseAutoColor(state, player, stackCardId) : undefined;
        playCard(state, player.id, stackCardId, declaredColor, true);
      } else {
        resolveStackDraw(state, player);
      }
      changed = true;
      continue;
    }

    if (!isAutoControllable(state, player)) {
      state.autoPlayPendingAt = undefined;
      return changed;
    }

    if (!autoActionDelayElapsed(state)) {
      return true;
    }

    if (autoPlaysCards(state, player)) {
      autoPlayTurn(state, player);
    } else {
      autoDrawTurn(state, player);
    }
    changed = true;
  }

  return changed;
}

function applyOpeningCard(state: GameStateInternal, card: Card): void {
  if (card.value === "skip") {
    state.currentSeat = seatAfter(state, state.currentSeat);
  } else if (card.value === "reverse") {
    state.direction = -1;
    if (activePlayers(state).length === 2) {
      state.currentSeat = seatAfter(state, state.currentSeat);
    }
  } else if (card.value === "draw1" || card.value === "draw2" || card.value === "draw5") {
    const target = findPlayerBySeat(state, state.currentSeat);
    const amount = drawPenaltyAmount(card.value);
    state.currentSeat = seatAfter(state, target.seat);
    queueFixedDraw(state, target, amount, "opening", { type: "setDeadline" });
  } else if (card.value === "flip") {
    scheduleFlip(state, currentPlayer(state).id, 1, true);
  }
}

function applyBatchCards(
  state: GameStateInternal,
  player: PlayerState,
  cards: Card[],
  handBefore: Card[],
  activeColorBefore: Color
): void {
  const value = cards[0]!.value;
  const count = cards.length;
  const existingStack = state.pendingStack;

  if (value === "skip") {
    let skippedSeat = player.seat;
    for (let index = 0; index < count; index += 1) {
      skippedSeat = nextOpponentSeat(state, skippedSeat, player.id);
    }
    state.currentSeat = seatAfter(state, skippedSeat);
    setTurnDeadline(state);
    pushLog(state, "skip", `${count} players were skipped by the batch.`, {
      kind: "skip",
      actorId: player.id,
      amount: count,
      level: Math.min(8, count)
    });
    return;
  }

  if (value === "reverse") {
    if (count % 2 === 1) {
      state.direction = state.direction === 1 ? -1 : 1;
    }
    state.currentSeat = activePlayers(state).length === 2 ? player.seat : seatAfter(state, player.seat);
    setTurnDeadline(state);
    pushLog(state, "reverse", `Turn direction changed ${count} times.`, {
      kind: "reverse",
      actorId: player.id,
      amount: count,
      level: Math.min(8, count)
    });
    return;
  }

  if (value === "draw1" || value === "draw2" || value === "draw5") {
    const amount = drawPenaltyAmount(value);
    const totalDraw = count * amount;
    if (existingStack) {
      applyStackedBatch(state, player, totalDraw);
      return;
    }

    if (penaltyWaitsForAnswer(state)) {
      startStack(state, player, value, totalDraw);
      return;
    }

    const target = findPlayerBySeat(state, seatAfter(state, player.seat));
    state.currentSeat = seatAfter(state, target.seat);
    pushLog(state, "draw", `${target.nickname} drew ${totalDraw} cards.`, {
      kind: "penalty",
      actorId: player.id,
      targetIds: [target.id],
      amount: totalDraw,
      level: Math.min(8, count)
    });
    queueFixedDraw(state, target, totalDraw, "penalty", { type: "setDeadline", offenderId: player.id });
    return;
  }

  if (value === "wild2" || value === "wild4" || value === "wild3") {
    const amount = wildPenaltyAmount(value);
    const totalDraw = count * amount;
    if (existingStack) {
      applyStackedBatch(state, player, totalDraw);
      return;
    }

    const guilty = value !== "wild2" && handBefore.some((item) => !cards.some((batchCard) => batchCard.id === item.id) && item.color === activeColorBefore);
    const certainlyLegalFinalPlay = player.hand.length === 0 && !guilty;
    if (penaltyWaitsForAnswer(state)) {
      startStack(
        state,
        player,
        value,
        totalDraw,
        value !== "wild2" && state.settings.challengeEnabled && !certainlyLegalFinalPlay
          ? { challenge: { declaredColor: state.activeColor ?? "red", guilty } }
          : {}
      );
      return;
    }

    const target = findPlayerBySeat(state, seatAfter(state, player.seat));
    if (value === "wild2" || !state.settings.challengeEnabled || certainlyLegalFinalPlay) {
      state.currentSeat = seatAfter(state, target.seat);
      pushLog(state, "challenge", `${target.nickname} took ${totalDraw} cards.`);
      queueFixedDraw(state, target, totalDraw, "penalty", { type: "setDeadline", offenderId: player.id });
      return;
    }

    state.pendingChallenge = {
      kind: value,
      offenderId: player.id,
      challengerId: target.id,
      declaredColor: state.activeColor ?? "red",
      guilty,
      drawCount: totalDraw
    };
    state.currentSeat = target.seat;
    setTurnDeadline(state);
    pushLog(state, "wild", `${target.nickname} must choose whether to challenge.`);
    return;
  }

  if (value === "wildColor") {
    const targetColor = state.activeColor;
    if (!targetColor) throw new GameError("missing_color", "Choose a target color.");
    if (existingStack) {
      applyStackedBatch(state, player, count, targetColor);
      return;
    }
    if (penaltyWaitsForAnswer(state)) {
      startStack(state, player, "wildColor", count, { targetColor });
      return;
    }
    const target = findPlayerBySeat(state, seatAfter(state, player.seat));
    state.currentSeat = seatAfter(state, target.seat);
    queueColorHunt(state, target, targetColor, count, { type: "setDeadline", offenderId: player.id });
    return;
  }

  if (value === "flip") {
    scheduleFlip(state, player.id, count);
    return;
  }

  if (value === "wild") {
    pushLog(state, "wild", `Active color is ${state.activeColor}.`, {
      kind: "wild",
      actorId: player.id,
      ...(state.activeColor ? { color: state.activeColor } : {}),
      level: Math.min(8, count)
    });
  }

  if (startHandSwap(state, player, value)) {
    return;
  }

  advanceTurn(state);
}

function extendStack(
  state: GameStateInternal,
  player: PlayerState,
  stack: PendingStackInternal,
  amount: number,
  targetColor?: Color
): void {
  const stackedOut = player.hand.length === 0;
  if (stackedOut && isLastStand(state)) {
    finishLastStandPlayer(state, player.id);
  }

  const target = findPlayerBySeat(state, seatAfter(state, player.seat));
  const roundWinnerId = stack.roundWinnerId ?? (!isLastStand(state) && stackedOut ? player.id : undefined);
  if (stack.challengeable) {
    state.pendingChallenge = undefined;
  }
  const totalDraw = stack.totalDraw + amount;
  state.pendingStack = {
    kind: stack.kind,
    targetPlayerId: target.id,
    totalDraw,
    ...(stack.kind === "wildColor" ? { targetColor: targetColor ?? stack.targetColor } : {}),
    challengeable: false,
    ...(roundWinnerId ? { roundWinnerId } : {})
  };
  state.currentSeat = target.seat;
  setTurnDeadline(state);
  pushLog(state, "draw", `${target.nickname} must stack or draw ${totalDraw} cards.`, {
    kind: "stack",
    actorId: player.id,
    targetIds: [target.id],
    amount: totalDraw,
    level: Math.min(8, Math.max(1, Math.ceil(totalDraw / 2)))
  });
  settlePendingStackIfUnstackable(state);
}

function applyStackedBatch(state: GameStateInternal, player: PlayerState, amount: number, targetColor?: Color): void {
  const stack = state.pendingStack;
  if (!stack) {
    throw new GameError("invalid_batch", "There is no draw stack for this batch.");
  }
  extendStack(state, player, stack, amount, targetColor);
}

function nextOpponentSeat(state: GameStateInternal, fromSeat: number, actorId: string): number {
  let seat = seatAfter(state, fromSeat);
  while (findPlayerBySeat(state, seat).id === actorId) {
    seat = seatAfter(state, seat);
  }
  return seat;
}

function applyPlayedCard(
  state: GameStateInternal,
  player: PlayerState,
  card: Card,
  handBefore: Card[],
  options: { resetStackFromJumpIn?: boolean; stackWinnerId?: string; prevColor?: Color } = {}
): void {
  const inherited = options.stackWinnerId ? { roundWinnerId: options.stackWinnerId } : {};
  if (card.value === "skip") {
    const skipped = findPlayerBySeat(state, seatAfter(state, player.seat));
    pushLog(state, "skip", `${skipped.nickname} was skipped.`, {
      kind: "skip",
      actorId: player.id,
      targetIds: [skipped.id],
      amount: 1,
      level: sameValueDiscardRun(state, card.value)
    });
    advanceTurn(state, 1);
    return;
  }

  if (card.value === "reverse") {
    state.direction = state.direction === 1 ? -1 : 1;
    pushLog(state, "reverse", "Turn direction changed.", {
      kind: "reverse",
      actorId: player.id,
      amount: 1,
      level: sameValueDiscardRun(state, card.value)
    });
    advanceTurn(state, activePlayers(state).length === 2 ? 1 : 0);
    return;
  }

  if (card.value === "draw1" || card.value === "draw2" || card.value === "draw5") {
    const amount = drawPenaltyAmount(card.value);
    if (penaltyWaitsForAnswer(state)) {
      startStack(state, player, card.value, amount, inherited);
      return;
    }

    const target = findPlayerBySeat(state, seatAfter(state, player.seat));
    state.currentSeat = seatAfter(state, target.seat);
    pushLog(state, "draw", `${target.nickname} drew ${amount} cards.`, {
      kind: "penalty",
      actorId: player.id,
      targetIds: [target.id],
      amount,
      level: sameValueDiscardRun(state, card.value)
    });
    queueFixedDraw(state, target, amount, "penalty", { type: "setDeadline", offenderId: player.id });
    return;
  }

  if (card.value === "wild2" || card.value === "wild4" || card.value === "wild3") {
    const amount = wildPenaltyAmount(card.value);
    const previousColor = options.prevColor;
    const guilty = card.value !== "wild2" && previousColor ? handBefore.some((item) => item.color === previousColor) : false;
    const certainlyLegalFinalPlay = player.hand.length === 0 && !guilty;
    if (penaltyWaitsForAnswer(state)) {
      const challengeable =
        card.value !== "wild2" && state.settings.challengeEnabled && !options.resetStackFromJumpIn && !certainlyLegalFinalPlay;
      startStack(state, player, card.value, amount, {
        ...inherited,
        ...(challengeable ? { challenge: { declaredColor: state.activeColor ?? "red", guilty } } : {})
      });
      return;
    }

    const target = findPlayerBySeat(state, seatAfter(state, player.seat));
    if (card.value === "wild2" || !state.settings.challengeEnabled || certainlyLegalFinalPlay) {
      state.currentSeat = seatAfter(state, target.seat);
      pushLog(state, "challenge", `${target.nickname} took ${amount} cards.`);
      queueFixedDraw(state, target, amount, "penalty", { type: "setDeadline", offenderId: player.id });
      return;
    }

    state.pendingChallenge = {
      kind: card.value,
      offenderId: player.id,
      challengerId: target.id,
      declaredColor: state.activeColor ?? "red",
      guilty,
      drawCount: amount
    };
    state.currentSeat = target.seat;
    setTurnDeadline(state);
    pushLog(state, "wild", `${target.nickname} must choose whether to challenge.`);
    return;
  }

  if (card.value === "wildColor") {
    const targetColor = state.activeColor;
    if (!targetColor) throw new GameError("missing_color", "Choose a target color.");
    if (penaltyWaitsForAnswer(state)) {
      startStack(state, player, "wildColor", 1, { ...inherited, targetColor });
      return;
    }
    const target = findPlayerBySeat(state, seatAfter(state, player.seat));
    state.currentSeat = seatAfter(state, target.seat);
    queueColorHunt(state, target, targetColor, 1, { type: "setDeadline", offenderId: player.id });
    return;
  }

  if (card.value === "flip") {
    scheduleFlip(state, player.id, 1);
    return;
  }

  if (card.value === "wild") {
    pushLog(state, "wild", `Active color is ${state.activeColor}.`, {
      kind: "wild",
      actorId: player.id,
      ...(state.activeColor ? { color: state.activeColor } : {}),
      level: sameValueDiscardRun(state, card.value)
    });
  }

  if (state.settings.modeId === "chaos" && isChaosCardValue(card.value)) {
    applyChaosCard(state, player, card);
    return;
  }

  if (startHandSwap(state, player, card.value)) {
    return;
  }

  advanceTurn(state);
}

function isChaosCardValue(value: CardValue): boolean {
  return value === "throwup" || isChaosSpecialValue(value);
}

function isAnyColorOpen(state: GameStateInternal, discardTop: Card): boolean {
  return state.settings.modeId === "chaos" && discardTop.color === null && isActiveChaosSpecialValue(discardTop.value);
}

function applyChaosCard(state: GameStateInternal, player: PlayerState, card: Card): void {
  switch (card.value) {
    case "throwup":
      startThrowupSequence(state, player, card.color ?? state.activeColor);
      return;
    case "flashbang":
      startFlashbangSequence(state, player);
      return;
    case "steal":
      startChaosTargetChoice(state, "steal", player);
      return;
    case "favor":
      startChaosTargetChoice(state, "favor", player);
      return;
    case "timeskip":
      startTimeSkip(state, player);
      return;
    case "nuke":
      startNukeOpening(state, player);
      return;
    case "peek":
      startPeekReveal(state, player);
      return;
    default:
      throw new GameError("inactive_chaos_card", "That Chaos card is not active in this mode.");
  }
}

function finishChaosCard(state: GameStateInternal, player: PlayerState): boolean {
  syncAllPlayerHands(state);
  if (checkChaosEliminations(state)) {
    return true;
  }
  if (player.hand.length === 0 && !player.finishedRank) {
    finishPlayerOrCompleteRound(state, player.id);
    return true;
  }
  updateOneWindowAfterPlay(state, player);
  return state.phase !== "playing";
}

function startThrowupSequence(state: GameStateInternal, player: PlayerState, color?: Color): void {
  const now = Date.now();
  const chainId = nextChaosId(state);
  const affectedCards = color ? player.hand.filter((item) => item.color === color) : [];
  const duration = Math.max(
    CHAOS_THROWUP_MIN_MS,
    CHAOS_THROWUP_BASE_MS + Math.min(24, affectedCards.length) * CHAOS_THROWUP_CARD_MS
  );
  state.pendingChaos = {
    id: chainId,
    kind: "throwup",
    phase: "sequence",
    actorId: player.id,
    affectedCards,
    startsAt: now,
    resolvesAt: now + duration
  };
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitChaosPresentation(state, "throwup", "sequence", player.id, chainId, now, now + duration, {
    amount: affectedCards.length,
    ...(color ? { color } : {})
  });
}

function startFlashbangSequence(state: GameStateInternal, player: PlayerState): void {
  const now = Date.now();
  const chainId = nextChaosId(state);
  const targetIds = activePlayers(state).map((target) => target.id);
  state.pendingChaos = {
    id: chainId,
    kind: "flashbang",
    phase: "sequence",
    actorId: player.id,
    startsAt: now,
    resolvesAt: now + CHAOS_FLASHBANG_SEQUENCE_MS
  };
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitChaosPresentation(
    state,
    "flashbang",
    "sequence",
    player.id,
    chainId,
    now,
    now + CHAOS_FLASHBANG_SEQUENCE_MS,
    { targetIds }
  );
}

function startChaosTargetChoice(state: GameStateInternal, kind: "steal" | "favor", player: PlayerState): void {
  const now = Date.now();
  const chainId = nextChaosId(state);
  const resolvesAt = now + (kind === "steal" ? CHAOS_STEAL_OPENING_MS : CHAOS_FAVOR_OPENING_MS);
  const eligibleTargetIds = activePlayers(state)
    .filter((target) => target.id !== player.id && target.hand.length > 0)
    .map((target) => target.id);
  state.pendingChaos = {
    id: chainId,
    kind,
    phase: "opening",
    actorId: player.id,
    eligibleTargetIds,
    startsAt: now,
    resolvesAt
  };
  state.currentSeat = player.seat;
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitChaosPresentation(state, kind, "opening", player.id, chainId, now, resolvesAt);
}

function startPeekReveal(state: GameStateInternal, player: PlayerState): void {
  const now = Date.now();
  const chainId = nextChaosId(state);
  state.pendingChaos = {
    id: chainId,
    kind: "peek",
    phase: "opening",
    actorId: player.id,
    startsAt: now,
    resolvesAt: now + CHAOS_PEEK_OPENING_MS
  };
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitChaosPresentation(state, "peek", "opening", player.id, chainId, now, now + CHAOS_PEEK_OPENING_MS);
}

function startTimeSkip(state: GameStateInternal, player: PlayerState): void {
  const now = Date.now();
  const chainId = nextChaosId(state);
  const autoTargetIds = playersUntilActor(state, player);
  state.pendingChaos = {
    id: chainId,
    kind: "timeskip",
    phase: "opening",
    actorId: player.id,
    autoTargetIds,
    startsAt: now,
    resolvesAt: now + CHAOS_TIMESKIP_OPENING_MS
  };
  state.currentSeat = player.seat;
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitChaosPresentation(state, "timeskip", "opening", player.id, chainId, now, now + CHAOS_TIMESKIP_OPENING_MS);
}

function startNukeOpening(state: GameStateInternal, player: PlayerState): void {
  const now = Date.now();
  const chainId = nextChaosId(state);
  state.pendingChaos = {
    id: chainId,
    kind: "nuke",
    phase: "opening",
    actorId: player.id,
    playedCards: [],
    startsAt: now,
    resolvesAt: now + CHAOS_NUKE_OPENING_MS
  };
  state.currentSeat = player.seat;
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitChaosPresentation(state, "nuke", "opening", player.id, chainId, now, now + CHAOS_NUKE_OPENING_MS);
}

function beginNukeCountdown(state: GameStateInternal, pending: PendingChaosInternal, now: number): void {
  const actor = findPlayer(state, pending.actorId);
  pending.phase = "countdown";
  pending.playedCards = [];
  pending.startsAt = now;
  pending.countdownEndsAt = now + NUKE_COUNTDOWN_MS;
  pending.resolvesAt = pending.countdownEndsAt;
  delete pending.detonationEndsAt;
  delete pending.punishedPlayerId;

  const finished = finishChaosCard(state, actor);
  if (state.phase !== "playing" || state.pendingChaos !== pending) {
    return;
  }

  if (!finished || currentPlayer(state).id === actor.id) {
    advanceTurn(state);
  } else {
    setTurnDeadline(state);
  }
  emitChaosPresentation(
    state,
    "nuke",
    "countdown",
    actor.id,
    pending.id,
    now,
    pending.countdownEndsAt
  );
}

function emitChaosPresentation(
  state: GameStateInternal,
  chaosKind: ChaosEffectKind,
  phase: PendingChaosPhase,
  actorId: string,
  chainId: number,
  startsAt: number,
  resolvesAt: number,
  options?: Pick<PresentationEvent, "targetIds" | "amount" | "color">
): void {
  emitPresentation(state, {
    kind: "chaos",
    chainId,
    chaosKind,
    phase,
    actorId,
    ...(options?.targetIds ? { targetIds: options.targetIds } : {}),
    ...(options?.amount !== undefined ? { amount: options.amount } : {}),
    ...(options?.color ? { color: options.color } : {}),
    startsAt,
    resolvesAt
  });
}

function nextChaosId(state: GameStateInternal): number {
  state.presentationEventSeq += 1;
  return state.presentationEventSeq;
}

function nextOpponentWithCards(state: GameStateInternal, player: PlayerState): PlayerState | undefined {
  let seat = player.seat;
  for (let index = 0; index < activePlayers(state).length - 1; index += 1) {
    seat = seatAfter(state, seat);
    const target = findPlayerBySeat(state, seat);
    if (target.id !== player.id && target.hand.length > 0) return target;
  }
  return undefined;
}

export function chooseChaosTarget(state: GameStateInternal, playerId: string, targetId: string): void {
  ensurePlaying(state);
  ensureNotPaused(state);
  const pending = state.pendingChaos;
  if (!pending || pending.phase !== "chooseTarget") {
    throw new GameError("no_chaos_choice", "There is no Chaos target to choose.");
  }
  if (pending.chooserId !== playerId || pending.actorId !== playerId) {
    throw new GameError("not_chaos_chooser", "Only the Chaos card player can choose this target.");
  }
  const chooser = findPlayer(state, playerId);
  ensurePlayerInteractive(chooser);
  const target = findPlayer(state, targetId);
  if (target.id === chooser.id || target.finishedRank || target.hand.length === 0 || !pending.eligibleTargetIds?.includes(target.id)) {
    throw new GameError("invalid_chaos_target", "Choose a valid Chaos target.");
  }

  setChaosCardChoice(state, pending, target);
}

export function chooseChaosCard(state: GameStateInternal, playerId: string, cardId: string): void {
  ensurePlaying(state);
  ensureNotPaused(state);
  const pending = state.pendingChaos;
  if (!pending || pending.phase !== "chooseCard" || !pending.targetId) {
    throw new GameError("no_chaos_card_choice", "There is no Chaos card to choose.");
  }
  if (pending.chooserId !== playerId) {
    throw new GameError("not_chaos_chooser", "Only the current Chaos chooser can choose this card.");
  }
  ensurePlayerInteractive(findPlayer(state, playerId));

  resolveChaosCardChoice(state, pending, cardId);
}

/** A bot takes the timeout's default pick, only without the wait. */
function choiceMs(chooser: PlayerState): number {
  return chooser.isBot ? BOT_CHOICE_MS : CHAOS_CHOICE_MS;
}

function beginChaosTargetChoice(state: GameStateInternal, pending: PendingChaosInternal, now: number): void {
  const actor = findPlayer(state, pending.actorId);
  const eligibleTargetIds = activePlayers(state)
    .filter((target) => target.id !== actor.id && target.hand.length > 0)
    .map((target) => target.id);
  if (eligibleTargetIds.length === 0) {
    finishPendingChaos(state, actor.id, true);
    return;
  }

  pending.phase = "chooseTarget";
  pending.chooserId = actor.id;
  pending.eligibleTargetIds = eligibleTargetIds;
  delete pending.targetId;
  pending.startsAt = now;
  pending.resolvesAt = now + choiceMs(actor);
  state.currentSeat = actor.seat;
  state.turnDeadline = pending.resolvesAt;
  emitChaosPresentation(state, pending.kind, "chooseTarget", actor.id, pending.id, now, pending.resolvesAt);
}

function beginChaosCardChoice(state: GameStateInternal, pending: PendingChaosInternal, now: number): void {
  const actor = findPlayer(state, pending.actorId);
  const target = pending.targetId ? findPlayer(state, pending.targetId) : undefined;
  if (!target || target.hand.length === 0) {
    finishPendingChaos(state, actor.id, true);
    return;
  }

  if (target.hand.length === 1) {
    resolveChaosCardChoice(state, pending, target.hand[0]!.id);
    return;
  }

  pending.phase = "chooseCard";
  pending.chooserId = pending.kind === "steal" ? actor.id : target.id;
  pending.startsAt = now;
  pending.resolvesAt = now + choiceMs(pending.kind === "steal" ? actor : target);
  state.currentSeat = pending.kind === "favor" ? target.seat : actor.seat;
  state.turnDeadline = pending.resolvesAt;
  emitChaosPresentation(state, pending.kind, "chooseCard", actor.id, pending.id, now, pending.resolvesAt, { targetIds: [target.id] });
}

function beginPeekReveal(state: GameStateInternal, pending: PendingChaosInternal, now: number): void {
  pending.phase = "reveal";
  pending.startsAt = now;
  pending.resolvesAt = now + CHAOS_REVEAL_MS;
  emitChaosPresentation(state, "peek", "reveal", pending.actorId, pending.id, now, pending.resolvesAt, {
    targetIds: activePlayers(state).map((target) => target.id)
  });
}

function beginTimeSkipAutoplay(state: GameStateInternal, pending: PendingChaosInternal, now: number): void {
  const targets = (pending.autoTargetIds ?? []).filter((id) => {
    const target = state.players.find((player) => player.id === id);
    return Boolean(target && !target.finishedRank);
  });
  pending.phase = "autoplay";
  pending.autoTargetIds = targets;
  pending.autoIndex = 0;
  pending.nextAutoAt = now;
  pending.startsAt = now;
  pending.resolvesAt = now + Math.max(1, targets.length) * CHAOS_TIMESKIP_STEP_MS;
  if (targets[0]) {
    state.currentSeat = findPlayer(state, targets[0]).seat;
  }
  emitChaosPresentation(state, "timeskip", "autoplay", pending.actorId, pending.id, now, pending.resolvesAt, { targetIds: targets });
}

function beginTimeSkipReturn(state: GameStateInternal, pending: PendingChaosInternal, now: number): void {
  const actor = findPlayer(state, pending.actorId);
  pending.phase = "sequence";
  delete pending.nextAutoAt;
  pending.startsAt = now;
  pending.resolvesAt = now + CHAOS_TIMESKIP_STEP_MS;
  state.currentSeat = actor.finishedRank ? seatAfter(state, actor.seat) : actor.seat;
  emitChaosPresentation(state, "timeskip", "sequence", actor.id, pending.id, now, pending.resolvesAt, { targetIds: [actor.id] });
}

function resolveChaosOpening(state: GameStateInternal, pending: PendingChaosInternal, now: number): void {
  if (pending.kind === "steal" || pending.kind === "favor") {
    if (pending.targetId) {
      beginChaosCardChoice(state, pending, now);
    } else {
      beginChaosTargetChoice(state, pending, now);
    }
    return;
  }
  if (pending.kind === "peek") {
    beginPeekReveal(state, pending, now);
    return;
  }
  if (pending.kind === "timeskip") {
    beginTimeSkipAutoplay(state, pending, now);
  }
}

export function resolvePendingChaos(state: GameStateInternal): boolean {
  const pending = state.pendingChaos;
  if (!pending || state.phase !== "playing") {
    return false;
  }

  const now = Date.now();
  if (pending.kind === "nuke") {
    return resolveNukeChaos(state, pending, now);
  }

  if (pending.phase === "opening") {
    if ((pending.resolvesAt ?? 0) > now) return false;
    resolveChaosOpening(state, pending, now);
    return true;
  }

  if (pending.phase === "chooseTarget") {
    if ((pending.resolvesAt ?? 0) > now) return false;
    const actor = findPlayer(state, pending.actorId);
    const fallback = nextOpponentWithCards(state, actor);
    if (!fallback) {
      finishPendingChaos(state, pending.actorId, true);
      return true;
    }
    setChaosCardChoice(state, pending, fallback);
    return true;
  }

  if (pending.phase === "chooseCard") {
    if ((pending.resolvesAt ?? 0) > now) return false;
    const target = pending.targetId ? findPlayer(state, pending.targetId) : undefined;
    const fallback = target ? target.hand[0] : undefined;
    if (!fallback) {
      finishPendingChaos(state, pending.actorId, true);
      return true;
    }
    resolveChaosCardChoice(state, pending, fallback.id);
    return true;
  }

  if (pending.phase === "sequence" || pending.phase === "reveal") {
    if ((pending.resolvesAt ?? 0) > now) return false;
    if (pending.kind === "throwup") {
      resolveThrowupSequence(state, pending);
    } else if (pending.kind === "flashbang") {
      resolveFlashbangSequence(state);
      // A last-card Flashbang can deal the empty hand to someone other than the actor.
      const emptied = activePlayers(state).find((player) => player.hand.length === 0 && player.id !== pending.actorId);
      if (emptied) {
        finishPlayerOrCompleteRound(state, emptied.id);
        if (state.phase !== "playing") {
          return true;
        }
      }
    } else if (pending.kind === "steal" || pending.kind === "favor") {
      resolveChaosTransferSequence(state, pending);
      return true;
    } else if (pending.kind === "timeskip") {
      finishTimeSkipReturn(state, pending);
      return true;
    }
    finishPendingChaos(state, pending.actorId, true);
    return true;
  }

  if (pending.phase === "autoplay" && pending.kind === "timeskip") {
    return resolveTimeSkipAutoplay(state, pending, now);
  }

  return false;
}

function setChaosCardChoice(state: GameStateInternal, pending: PendingChaosInternal, target: PlayerState): void {
  const now = Date.now();
  const resolvesAt = now + (pending.kind === "steal" ? CHAOS_STEAL_TARGET_OPENING_MS : CHAOS_FAVOR_TARGET_OPENING_MS);
  pending.phase = "opening";
  pending.targetId = target.id;
  delete pending.chooserId;
  delete pending.eligibleTargetIds;
  pending.startsAt = now;
  pending.resolvesAt = resolvesAt;
  state.currentSeat = findPlayer(state, pending.actorId).seat;
  state.turnDeadline = undefined;
  emitChaosPresentation(state, pending.kind, "opening", pending.actorId, pending.id, now, resolvesAt, { targetIds: [target.id] });
  pushLog(state, "play", `${findPlayer(state, pending.actorId).nickname} chose ${target.nickname} for ${pending.kind}.`, false);
}

function resolveChaosCardChoice(state: GameStateInternal, pending: PendingChaosInternal, cardId: string): void {
  const actor = findPlayer(state, pending.actorId);
  const target = pending.targetId ? findPlayer(state, pending.targetId) : undefined;
  if (!target) {
    finishPendingChaos(state, actor.id, true);
    return;
  }
  const cardIndex = target.hand.findIndex((card) => card.id === cardId);
  if (cardIndex < 0) {
    throw new GameError("invalid_chaos_card", "Choose a valid card from the target hand.");
  }
  const [chosen] = target.hand.splice(cardIndex, 1);
  if (chosen) {
    actor.hand.push(chosen);
    target.cardCount = target.hand.length;
    actor.cardCount = actor.hand.length;
    pushLog(state, "play", `${actor.nickname} received a card from ${target.nickname}.`, false);
  }
  const now = Date.now();
  const duration = pending.kind === "steal" ? CHAOS_STEAL_EXECUTE_MS : CHAOS_FAVOR_EXECUTE_MS;
  pending.phase = "sequence";
  delete pending.chooserId;
  pending.startsAt = now;
  pending.resolvesAt = now + duration;
  state.currentSeat = actor.seat;
  state.turnDeadline = undefined;
  emitChaosPresentation(state, pending.kind, "sequence", actor.id, pending.id, now, pending.resolvesAt, { targetIds: [target.id], amount: 1 });
}

function resolveChaosTransferSequence(state: GameStateInternal, pending: PendingChaosInternal): void {
  const actor = findPlayer(state, pending.actorId);
  const target = pending.targetId ? findPlayer(state, pending.targetId) : undefined;
  if (!target) {
    finishPendingChaos(state, actor.id, true);
    return;
  }

  if (pending.kind === "steal") {
    state.pendingChaos = undefined;
    state.turnDeadline = undefined;
    pushLog(state, "draw", `${target.nickname} drew 2 cards after Steal.`, false);
    queueFixedDraw(state, target, 2, "penalty", { type: "finishChaos", actorId: actor.id, advance: true });
    return;
  }

  if (target.hand.length === 0 && !target.finishedRank) {
    finishPlayerOrCompleteRound(state, target.id);
    if (state.phase !== "playing") {
      return;
    }
  }
  state.currentSeat = actor.seat;
  finishPendingChaos(state, actor.id, true);
}

function resolveThrowupSequence(state: GameStateInternal, pending: PendingChaosInternal): void {
  const actor = findPlayer(state, pending.actorId);
  const affectedIds = new Set((pending.affectedCards ?? []).map((card) => card.id));
  const discarded = actor.hand.filter((card) => affectedIds.has(card.id));
  actor.hand = actor.hand.filter((card) => !affectedIds.has(card.id));
  actor.cardCount = actor.hand.length;
  state.discardPile.push(...discarded);
  if (discarded.length > 0) {
    pushLog(state, "play", `${actor.nickname} threw up ${discarded.length} card${discarded.length === 1 ? "" : "s"}.`, false);
  }
}

function resolveFlashbangSequence(state: GameStateInternal): void {
  const players = activePlayers(state);
  if (players.length < 2) return;
  const hands = shuffleCards(players.map((player) => [...player.hand]));
  players.forEach((player, index) => {
    player.hand = hands[index] ?? [];
    player.cardCount = player.hand.length;
  });
  pushLog(state, "play", "Flashbang shuffled every active hand.", false);
}

function resolveTimeSkipAutoplay(state: GameStateInternal, pending: PendingChaosInternal, now: number): boolean {
  const targets = pending.autoTargetIds ?? [];
  if ((pending.nextAutoAt ?? 0) > now) return false;
  const index = pending.autoIndex ?? 0;
  if (index >= targets.length) {
    beginTimeSkipReturn(state, pending, now);
    return true;
  }

  const target = findPlayer(state, targets[index]!);
  state.currentSeat = target.seat;
  resolveTimeSkipAutoTurn(state, target);
  pending.autoIndex = index + 1;
  pending.nextAutoAt = now + CHAOS_TIMESKIP_STEP_MS;
  if (checkChaosEliminations(state)) {
    return true;
  }
  return true;
}

function finishTimeSkipReturn(state: GameStateInternal, pending: PendingChaosInternal): void {
  const actor = findPlayer(state, pending.actorId);
  state.pendingChaos = undefined;
  finishChaosCard(state, actor);
  if (state.phase !== "playing") return;
  state.currentSeat = actor.finishedRank ? seatAfter(state, actor.seat) : actor.seat;
  setTurnDeadline(state);
  pushLog(state, "skip", `${actor.nickname}'s Time Skip returned the turn.`, false);
}

function resolveTimeSkipAutoTurn(state: GameStateInternal, player: PlayerState): void {
  if (player.finishedRank) return;
  const card = player.hand.find((item) => timeSkipAutoPlayable(state, item));
  if (!card) {
    const drawn = takeCard(state);
    if (drawn) {
      player.hand.push(drawn);
      player.cardCount = player.hand.length;
      pushLog(state, "draw", `${player.nickname} auto-drew during Time Skip.`, false);
    }
    return;
  }
  player.hand = player.hand.filter((item) => item.id !== card.id);
  player.cardCount = player.hand.length;
  player.calledOne = false;
  state.discardPile.push(card);
  if (card.color) state.activeColor = card.color;
  pushLog(state, "play", `${player.nickname} auto-played ${cardLabel(card)} during Time Skip.`, {
    kind: "cardPlayed",
    actorId: player.id,
    cardValue: card.value,
    ...(state.activeColor ? { color: state.activeColor } : {}),
    level: sameValueDiscardRun(state, card.value)
  });
  // An auto-play that empties the hand must finish the player like any other
  // play would; otherwise they stay seated with zero cards and no rank.
  if (player.hand.length === 0 && !player.finishedRank) {
    finishPlayerOrCompleteRound(state, player.id);
  }
}

function timeSkipAutoPlayable(state: GameStateInternal, card: Card): boolean {
  if (card.color === null || card.value === "throwup" || isAnyChaosSpecialValue(card.value)) {
    return false;
  }
  const discardTop = topDiscard(state);
  if (discardTop.color === null && isActiveChaosSpecialValue(discardTop.value)) {
    return true;
  }
  return Boolean(state.activeColor && (card.color === state.activeColor || card.value === discardTop.value));
}

function resolveNukeChaos(state: GameStateInternal, pending: PendingChaosInternal, now: number): boolean {
  if (pending.phase === "opening") {
    if ((pending.resolvesAt ?? 0) > now) return false;
    beginNukeCountdown(state, pending, now);
    return true;
  }

  if (pending.phase === "countdown") {
    if ((pending.countdownEndsAt ?? 0) > now) return false;
    // Hold the detonation while a draw/batch/flip animation is mid-flight:
    // those flows move the seat on their own, so detonating now would punish
    // whoever the seat happens to point at rather than the active player.
    if (state.pendingDraw || state.pendingBatchPlay || state.pendingFlip) return false;
    const punished = currentPlayer(state);
    beginNukeDetonation(state, pending, punished, now);
    return true;
  }

  if (pending.phase !== "detonating") {
    return false;
  }

  if ((pending.resolvesAt ?? 0) > now) return false;
  const punished = pending.punishedPlayerId ? findPlayer(state, pending.punishedPlayerId) : currentPlayer(state);
  finishNukeDetonation(state, pending, punished);
  return true;
}

function beginNukeDetonation(
  state: GameStateInternal,
  pending: PendingChaosInternal,
  punished: PlayerState,
  now: number
): void {
  const resolvesAt = now + CHAOS_NUKE_DETONATION_MS;
  pending.phase = "detonating";
  pending.punishedPlayerId = punished.id;
  pending.startsAt = now;
  pending.resolvesAt = resolvesAt;
  pending.detonationEndsAt = resolvesAt;
  delete pending.countdownEndsAt;
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitChaosPresentation(state, "nuke", "detonating", pending.actorId, pending.id, now, resolvesAt, {
    targetIds: [punished.id],
    amount: pending.playedCards?.length ?? 0
  });
}

function finishNukeDetonation(state: GameStateInternal, pending: PendingChaosInternal, punished: PlayerState): void {
  const collected = collectNukePlayedCards(state, pending);
  punished.hand.push(...collected);
  punished.cardCount = punished.hand.length;
  punished.drawnCardId = undefined;
  // A draw stack built during the countdown is made of countdown-played cards,
  // and those just moved into the punished hand. Keeping the stack alive would
  // wedge the room: the seat moves on while only the stack target may act.
  const stackWinnerId = state.pendingStack?.roundWinnerId;
  state.pendingStack = undefined;
  state.pendingChallenge = undefined;
  if (punished.hand.length !== 1) {
    punished.calledOne = false;
    closeOneWindowForPlayer(state, punished.id);
  }
  pushLog(state, "draw", `${punished.nickname} took ${collected.length} Nuke countdown card${collected.length === 1 ? "" : "s"}.`, false);
  state.pendingChaos = undefined;
  if (stackWinnerId) {
    finishPlayerOrCompleteRound(state, stackWinnerId);
    return;
  }
  if (checkChaosEliminations(state)) {
    return;
  }
  state.currentSeat = seatAfter(state, punished.seat);
  setTurnDeadline(state);
}

function collectNukePlayedCards(state: GameStateInternal, pending: PendingChaosInternal): Card[] {
  const collectedIds = new Set((pending.playedCards ?? []).map((card) => card.id));
  const collected: Card[] = [];
  state.discardPile = state.discardPile.filter((card) => {
    if (!collectedIds.has(card.id)) return true;
    collected.push(card);
    return false;
  });
  // After a reshuffle mid-countdown every discard can be a countdown card, and play needs one to match.
  if (state.discardPile.length === 0 && collected.length > 0) {
    state.discardPile.push(collected.pop()!);
  }
  return collected;
}

function finishPendingChaos(state: GameStateInternal, actorId: string, advance: boolean): void {
  const actor = findPlayer(state, actorId);
  state.pendingChaos = undefined;
  const finished = finishChaosCard(state, actor);
  if (state.phase !== "playing") {
    return;
  }
  // When the effect finished the actor (or busted players and moved the seat),
  // the round still needs a live turn: never leave the seat on a finished
  // player or the deadline unset.
  const seatOnActor = currentPlayer(state).id === actor.id;
  if (seatOnActor && (advance || Boolean(actor.finishedRank))) {
    advanceTurn(state);
  } else if (!finished && advance) {
    advanceTurn(state);
  } else {
    setTurnDeadline(state);
  }
}

function playersUntilActor(state: GameStateInternal, actor: PlayerState): string[] {
  const result: string[] = [];
  let seat = actor.seat;
  for (let index = 0; index < activePlayers(state).length - 1; index += 1) {
    seat = seatAfter(state, seat);
    const player = findPlayerBySeat(state, seat);
    if (player.id === actor.id) break;
    result.push(player.id);
  }
  return result;
}

function recordNukePlayedCards(state: GameStateInternal, cards: Card[]): void {
  if (!isNukeCountdownActive(state)) return;
  const pending = state.pendingChaos;
  if (!pending) return;
  const seen = new Set((pending.playedCards ?? []).map((card) => card.id));
  pending.playedCards = [
    ...(pending.playedCards ?? []),
    ...cards.filter((card) => !seen.has(card.id))
  ];
}

// With either rule on, the target gets a chance to answer before the cards are drawn.
function penaltyWaitsForAnswer(state: GameStateInternal): boolean {
  return state.settings.stackingEnabled || state.settings.deflectEnabled;
}

function startStack(
  state: GameStateInternal,
  player: PlayerState,
  kind: PendingStack["kind"],
  amount: number,
  options: { challenge?: { declaredColor: Color; guilty: boolean }; targetColor?: Color; roundWinnerId?: string } = {}
): void {
  const { challenge, targetColor } = options;
  const stackedOut = player.hand.length === 0;
  if (stackedOut && isLastStand(state)) {
    finishLastStandPlayer(state, player.id);
  }

  const target = findPlayerBySeat(state, seatAfter(state, player.seat));
  const roundWinnerId = options.roundWinnerId ?? (!isLastStand(state) && stackedOut ? player.id : undefined);
  state.pendingStack = {
    kind,
    targetPlayerId: target.id,
    totalDraw: amount,
    ...(targetColor ? { targetColor } : {}),
    ...(challenge
      ? {
          challengeable: true,
          offenderId: player.id,
          declaredColor: challenge.declaredColor,
          guilty: challenge.guilty
        }
      : {}),
    ...(roundWinnerId ? { roundWinnerId } : {})
  };
  if (challenge) {
    state.pendingChallenge = {
      kind: kind === "wild3" ? "wild3" : "wild4",
      offenderId: player.id,
      challengerId: target.id,
      declaredColor: challenge.declaredColor,
      guilty: challenge.guilty,
      drawCount: amount
    };
  }
  state.currentSeat = target.seat;
  setTurnDeadline(state);
  pushLog(state, challenge ? "wild" : "draw", `${target.nickname} must ${challenge ? "choose: challenge, stack, or accept" : "stack or draw"} ${amount} cards.`, {
    kind: "stack",
    actorId: player.id,
    targetIds: [target.id],
    amount,
    level: Math.min(8, Math.max(1, Math.ceil(amount / 2))),
    ...(state.activeColor ? { color: state.activeColor } : {})
  });
  if (!challenge) {
    settlePendingStackIfUnstackable(state);
  }
}

function applyStackedCard(state: GameStateInternal, player: PlayerState, card: Card): void {
  const stack = state.pendingStack;
  const amount = stackDrawAmount(card);
  if (!stack || !amount) {
    throw new GameError("invalid_card", "Only a matching draw card can be stacked.");
  }
  extendStack(state, player, stack, amount, state.activeColor);
}

function applyDeflectedCard(state: GameStateInternal, player: PlayerState, card: Card): void {
  const stack = state.pendingStack;
  // Read before the direction flips and before a finished player leaves the seat order.
  const receiverId = stack ? deflectReceiverId(state, card, stack) : null;
  if (!stack || !receiverId) {
    throw new GameError("invalid_card", "That card cannot answer the pending draw penalty.");
  }

  const emptied = player.hand.length === 0;
  if (emptied && isLastStand(state)) {
    finishLastStandPlayer(state, player.id);
  }
  if (card.value === "reverse") {
    state.direction = state.direction === 1 ? -1 : 1;
  }

  const receiver = findPlayer(state, receiverId);
  const roundWinnerId = stack.roundWinnerId ?? (!isLastStand(state) && emptied ? player.id : undefined);
  if (stack.challengeable) {
    state.pendingChallenge = undefined;
  }
  state.pendingStack = {
    kind: stack.kind,
    targetPlayerId: receiver.id,
    totalDraw: stack.totalDraw,
    ...(stack.targetColor ? { targetColor: stack.targetColor } : {}),
    challengeable: false,
    ...(roundWinnerId ? { roundWinnerId } : {})
  };
  state.currentSeat = receiver.seat;
  setTurnDeadline(state);
  pushLog(state, "draw", `${player.nickname} deflected ${stack.totalDraw} cards to ${receiver.nickname}.`, {
    kind: "deflect",
    actorId: player.id,
    targetIds: [receiver.id],
    amount: stack.totalDraw
  });
  settlePendingStackIfUnstackable(state);
}

function resolveStackDraw(state: GameStateInternal, player: PlayerState): void {
  const stack = state.pendingStack;
  if (!stack || stack.targetPlayerId !== player.id) {
    return;
  }

  const winnerId = stack.roundWinnerId;
  state.pendingStack = undefined;
  state.currentSeat = seatAfter(state, player.seat);
  const continuation: DrawContinuation = winnerId
    ? { type: "finishWinner", winnerId }
    : { type: "setDeadline" };
  if (stack.kind === "wildColor" && stack.targetColor) {
    queueColorHunt(state, player, stack.targetColor, stack.totalDraw, continuation);
  } else {
    pushLog(state, "draw", `${player.nickname} drew ${stack.totalDraw} stacked cards.`);
    queueFixedDraw(state, player, stack.totalDraw, "penalty", continuation);
  }
}

function canStackCard(state: GameStateInternal, card: Card, stack: PendingStack): boolean {
  return state.settings.stackingEnabled && card.value === stack.kind && !stackReachesWinner(stack.targetPlayerId, stack, state);
}

function deflectReceiverId(state: GameStateInternal, card: Card, stack: PendingStack): string | null {
  return state.settings.deflectEnabled ? deflectTargetId(card, stack, state) : null;
}

function canAnswerStack(state: GameStateInternal, card: Card, stack: PendingStack): boolean {
  return canStackCard(state, card, stack) || deflectReceiverId(state, card, stack) !== null;
}

function canPlayerAnswerStack(state: GameStateInternal, player: PlayerState, stack: PendingStack): boolean {
  return !player.finishedRank && player.hand.some((card) => canAnswerStack(state, card, stack));
}

function settlePendingStackIfUnstackable(state: GameStateInternal): boolean {
  const stack = state.pendingStack;
  if (!stack || stack.challengeable || state.pendingOneCall || hasActiveOneWindow(state)) {
    return false;
  }

  const target = findPlayer(state, stack.targetPlayerId);
  if (canPlayerAnswerStack(state, target, stack)) {
    return false;
  }

  resolveStackDraw(state, target);
  return true;
}

function drawPenaltyAmount(value: CardValue): number {
  if (value === "draw1") return 1;
  if (value === "draw5") return 5;
  return 2;
}

function wildPenaltyAmount(value: CardValue): number {
  if (value === "wild2") return 2;
  if (value === "wild3") return 3;
  return 4;
}

function canJumpIn(state: GameStateInternal, player: PlayerState, cardId: string): boolean {
  if (!state.settings.jumpInEnabled || state.pendingChallenge || player.drawnCardId || player.finishedRank) {
    return false;
  }

  const discardTop = topDiscard(state);
  const card = player.hand.find((item) => item.id === cardId);
  const exactMatch = Boolean(card && discardTop && card.value === discardTop.value && card.color === discardTop.color);
  if (!exactMatch || !card) {
    return false;
  }

  const stack = state.pendingStack;
  return !stack || (state.settings.stackingEnabled && stackDrawAmount(card) !== null && !stackReachesWinner(player.id, stack, state));
}

function updateOneWindowAfterPlay(state: GameStateInternal, player: PlayerState): void {
  if (!state.settings.callEnabled) {
    player.calledOne = false;
    closeOneWindowForPlayer(state, player.id);
    return;
  }

  if (player.finishedRank) {
    closeOneWindowForPlayer(state, player.id);
    return;
  }

  if (player.hand.length === 1) {
    // Compute a per-round delay so the highest-ping player, the owner included,
    // still receives the snapshot before the window opens. Using RTT/2 (one-way
    // latency) + buffer ensures every client has the data in hand when opensAt fires.
    const activePings = state.players
      .filter((p) => p.connected && !p.away)
      .map((p) => leadPing(p.ping));
    const maxPing = Math.max(...activePings, 0);
    const networkDelay = Math.max(Math.ceil(maxPing / 2) + ONE_DELAY_EXTRA_MS, MIN_ONE_DELAY_MS);

    const opensAt = Date.now() + networkDelay;
    finalizePendingOneCall(state);
    player.calledOne = false;
    state.oneWindow = {
      playerId: player.id,
      opensAt,
      deadline: opensAt + ONE_CALL_WINDOW_MS
    };
    state.botOnePlan = planBotOne(state, player, opensAt);
  } else {
    player.calledOne = false;
    closeOneWindowForPlayer(state, player.id);
  }
}

// Flip and moving hands settle the One state themselves once their effect resolves.
function updateOneWindowForPlayedValue(state: GameStateInternal, player: PlayerState, value: CardValue): void {
  if (value === "flip") {
    return;
  }
  if (handSwapKindFor(state, player, value)) {
    player.calledOne = false;
    closeOneWindowForPlayer(state, player.id);
    return;
  }
  updateOneWindowAfterPlay(state, player);
}

function handSwapTargets(state: GameStateInternal, actor: PlayerState): PlayerState[] {
  return activePlayers(state).filter((target) => target.id !== actor.id && target.hand.length > 0);
}

function handSwapKindFor(state: GameStateInternal, actor: PlayerState, value: CardValue): HandSwapKind | null {
  if (state.settings.modeId !== "zeroSeven" || (value !== 7 && value !== 0)) {
    return null;
  }
  if (actor.hand.length === 0 || handSwapTargets(state, actor).length === 0) {
    return null;
  }
  return value === 7 ? "swap" : "rotate";
}

function startHandSwap(state: GameStateInternal, actor: PlayerState, value: CardValue): boolean {
  const kind = handSwapKindFor(state, actor, value);
  if (!kind) {
    return false;
  }

  state.seq += 1;
  const id = state.seq;
  state.currentSeat = actor.seat;
  if (kind === "rotate") {
    beginHandSwapMove(state, id, actor);
    return true;
  }

  const targets = handSwapTargets(state, actor);
  if (targets.length === 1 || !isAvailablePlayer(actor)) {
    beginHandSwapMove(state, id, actor, nextOpponentWithCards(state, actor));
    return true;
  }

  const now = Date.now();
  state.pendingHandSwap = {
    id,
    kind,
    phase: "chooseTarget",
    actorId: actor.id,
    eligibleTargetIds: targets.map((target) => target.id),
    startsAt: now,
    resolvesAt: now + choiceMs(actor)
  };
  state.turnDeadline = state.pendingHandSwap.resolvesAt;
  state.autoPlayPendingAt = undefined;
  return true;
}

function beginHandSwapMove(state: GameStateInternal, id: number, actor: PlayerState, target?: PlayerState): void {
  const startsAt = Date.now();
  const resolvesAt = startsAt + HAND_SWAP_MOVE_MS;
  state.pendingHandSwap = {
    id,
    kind: target ? "swap" : "rotate",
    phase: "moving",
    actorId: actor.id,
    ...(target ? { targetId: target.id } : {}),
    startsAt,
    resolvesAt
  };
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  emitPresentation(state, {
    kind: target ? "handSwap" : "handRotate",
    actorId: actor.id,
    targetIds: target ? [target.id] : activePlayers(state).map((player) => player.id),
    startsAt,
    resolvesAt
  });
}

export function chooseSwapTarget(state: GameStateInternal, playerId: string, targetId: string): void {
  ensurePlaying(state);
  ensureNotPaused(state);
  const pending = state.pendingHandSwap;
  if (!pending || pending.phase !== "chooseTarget") {
    throw new GameError("no_hand_swap_choice", "There is no hand swap to choose.");
  }
  if (pending.actorId !== playerId) {
    throw new GameError("not_hand_swap_chooser", "Only the player who played the 7 can choose.");
  }
  const actor = findPlayer(state, playerId);
  ensurePlayerInteractive(actor);
  const target = handSwapTargets(state, actor).find((player) => player.id === targetId);
  if (!target || !pending.eligibleTargetIds?.includes(target.id)) {
    throw new GameError("invalid_hand_swap_target", "Choose another player who has cards.");
  }

  beginHandSwapMove(state, pending.id, actor, target);
}

export function resolvePendingHandSwap(state: GameStateInternal): boolean {
  const pending = state.pendingHandSwap;
  if (!pending || state.phase !== "playing" || state.pauseReason) {
    return false;
  }

  // An actor who drops out keeps the rest of the time, so a page reload does not lose the choice.
  if (Date.now() < pending.resolvesAt) {
    return false;
  }

  const actor = findPlayer(state, pending.actorId);
  if (pending.phase === "chooseTarget") {
    const fallback = nextOpponentWithCards(state, actor);
    if (fallback) {
      beginHandSwapMove(state, pending.id, actor, fallback);
    } else {
      finishHandSwap(state, actor);
    }
    return true;
  }

  const received = new Map<PlayerState, Card[]>();
  if (pending.targetId) {
    const target = findPlayer(state, pending.targetId);
    received.set(actor, target.hand);
    received.set(target, actor.hand);
    pushLog(state, "play", `${actor.nickname} swapped hands with ${target.nickname}.`, false);
  } else {
    for (const giver of activePlayers(state)) {
      received.set(findPlayerBySeat(state, seatAfter(state, giver.seat)), giver.hand);
    }
    pushLog(state, "play", "Every hand moved one seat.", false);
  }

  for (const player of state.players) {
    player.drawnCardId = undefined;
  }
  for (const [player, hand] of received) {
    player.hand = hand;
  }
  syncAllPlayerHands(state);
  // Nobody can be caught for a last card they were handed; only the actor still has to call it.
  for (const player of received.keys()) {
    if (player.hand.length === 1) {
      player.calledOne = state.settings.callEnabled;
    }
  }
  finishHandSwap(state, actor);
  return true;
}

function finishHandSwap(state: GameStateInternal, actor: PlayerState): void {
  state.pendingHandSwap = undefined;
  updateOneWindowAfterPlay(state, actor);
  state.currentSeat = actor.seat;
  advanceTurn(state);
}

// The 7 or 0 is already on the pile, so a lost swap ends the actor's turn instead of restarting it.
function settleHandSwapAfterKick(state: GameStateInternal, actor: PlayerState): void {
  const pending = state.pendingHandSwap;
  if (pending?.phase === "moving") {
    return;
  }

  const [target, ...others] = handSwapTargets(state, actor);
  if (!pending || !target) {
    finishHandSwap(state, actor);
  } else if (others.length === 0) {
    beginHandSwapMove(state, pending.id, actor, target);
  }
}

function finishPlayerOrCompleteRound(state: GameStateInternal, winnerId: string): void {
  if (!isLastStand(state)) {
    completeRound(state, winnerId);
    return;
  }

  finishLastStandPlayer(state, winnerId);
  if (maybeCompleteLastStandRound(state)) {
    return;
  }
  // The effect of the last card may have stopped the clock, and the next player needs it again.
  if (!syncPauseState(state).paused && state.turnDeadline === undefined) {
    setTurnDeadline(state);
  }
}

function finishLastStandPlayer(state: GameStateInternal, playerId: string): void {
  const player = findPlayer(state, playerId);
  if (player.finishedRank) {
    return;
  }

  const placements = state.lastStandPlacements ?? [];
  const rank = placements.length + 1;
  player.finishedRank = rank;
  player.cardCount = 0;
  player.calledOne = false;
  player.drawnCardId = undefined;
  closeOneWindowForPlayer(state, player.id);

  state.lastStandPlacements = [
    ...placements,
    {
      playerId: player.id,
      rank,
      finishedAt: Date.now()
    }
  ];

  if (!state.roundWinnerId) {
    state.roundWinnerId = player.id;
  }

  pushLog(state, "round", `${player.nickname} finished in place ${rank}.`);
}

function maybeCompleteLastStandRound(state: GameStateInternal): boolean {
  if (!isLastStand(state) || state.phase !== "playing" || state.pendingChallenge || state.pendingStack || state.pendingFlip) {
    return false;
  }

  const remaining = activePlayers(state);
  if (remaining.length > 1) {
    return false;
  }

  const loser = remaining[0];
  if (loser && !loser.finishedRank) {
    const placements = state.lastStandPlacements ?? [];
    const rank = placements.length + 1;
    loser.finishedRank = rank;
    loser.cardCount = loser.hand.length;
    loser.calledOne = false;
    closeOneWindowForPlayer(state, loser.id);
    state.lastStandPlacements = [
      ...placements,
      {
        playerId: loser.id,
        rank,
        finishedAt: Date.now(),
        isLoser: true
      }
    ];
    pushLog(state, "round", `${loser.nickname} finished last in Last Stand.`);
  }

  state.phase = "roundEnd";
  if (state.roundWinnerId) {
    emitPresentation(state, {
      kind: "roundEnd",
      actorId: state.roundWinnerId,
      targetIds: loser ? [loser.id] : [],
      startsAt: Date.now(),
      resolvesAt: Date.now() + 2_000
    });
  }
  state.turnDeadline = undefined;
  state.pendingChallenge = undefined;
  state.pendingStack = undefined;
  state.pendingBatchPlay = undefined;
  state.pendingChaos = undefined;
  state.pendingHandSwap = undefined;
  state.pendingDraw = undefined;
  state.pendingFlip = undefined;
  state.oneWindow = undefined;
  state.pendingOneCall = undefined;
  state.pendingOneCatch = undefined;
  state.pauseReason = undefined;
  return true;
}

function scoreHandBreakdown(state: GameStateInternal, hand: Card[]): { numberPoints: number; actionPoints: number; wildPoints: number; handValue: number } {
  const mode = getMode(state.settings);
  let numberPoints = 0;
  let actionPoints = 0;
  let wildPoints = 0;

  for (const card of hand) {
    const value = mode.scoreHand([card]);
    if (typeof card.value === "number") {
      numberPoints += value;
    } else if (isWildScoreCard(state, card)) {
      wildPoints += value;
    } else {
      actionPoints += value;
    }
  }

  return { numberPoints, actionPoints, wildPoints, handValue: numberPoints + actionPoints + wildPoints };
}

function isWildScoreCard(state: GameStateInternal, card: Card): boolean {
  if (state.settings.modeId === "flip") {
    return card.value === "wild" || card.value === "wild3" || card.value === "wildColor";
  }

  if (state.settings.modeId === "chaos") {
    return card.value === "wild" || card.value === "wild2" || isActiveChaosSpecialValue(card.value);
  }

  return card.value === "wild" || card.value === "wild4";
}

function completeRound(state: GameStateInternal, winnerId: string): void {
  // A round can only be completed once: a second call (e.g. a chaos effect and
  // the play that triggered it both detecting the empty hand) would add the
  // losers' hand points to the winner's score a second time.
  if (state.phase === "roundEnd" || state.phase === "gameEnd") {
    return;
  }
  const winner = findPlayer(state, winnerId);
  const winnerTeam = state.settings.teamsEnabled ? winner.team : undefined;
  const winners = winnerTeam === undefined ? [winner] : state.players.filter((player) => player.team === winnerTeam);
  const losers = state.players.filter((player) => !winners.includes(player));
  const breakdownPlayers = losers.map((player) => {
    const parts = scoreHandBreakdown(state, player.hand);
    return {
      playerId: player.id,
      cardCount: player.hand.length,
      handValue: parts.handValue,
      numberPoints: parts.numberPoints,
      actionPoints: parts.actionPoints,
      wildPoints: parts.wildPoints
    };
  });
  const score = breakdownPlayers.reduce((total, player) => total + player.handValue, 0);

  for (const player of winners) {
    player.score += score;
  }
  state.phase = state.settings.scoreTarget === 500 && winners.some((player) => player.score >= 500) ? "gameEnd" : "roundEnd";
  state.roundWinnerId = winner.id;
  if (state.phase === "gameEnd") {
    state.gameWinnerId = winner.id;
  }

  state.roundScore = {
    winnerId: winner.id,
    ...(winnerTeam !== undefined ? { winnerTeam } : {}),
    total: score,
    isGameEnd: state.phase === "gameEnd",
    players: breakdownPlayers
  };

  state.turnDeadline = undefined;
  state.pendingChallenge = undefined;
  state.pendingStack = undefined;
  state.pendingBatchPlay = undefined;
  state.pendingChaos = undefined;
  state.pendingHandSwap = undefined;
  state.pendingDraw = undefined;
  state.pendingFlip = undefined;
  state.oneWindow = undefined;
  state.pendingOneCall = undefined;
  state.pendingOneCatch = undefined;
  state.pauseReason = undefined;
  pushLog(state, "round", `${winner.nickname} won the round with ${score} points.`, {
    kind: "roundEnd",
    actorId: winner.id,
    targetIds: losers.map((player) => player.id),
    amount: score
  });
}

function finalizePendingOneCall(state: GameStateInternal): void {
  const pending = state.pendingOneCall;
  if (!pending) {
    return;
  }

  state.pendingOneCall = undefined;

  const player = state.players.find((item) => item.id === pending.playerId);
  if (state.phase !== "playing" || !player || player.finishedRank || player.hand.length !== 1 || state.oneWindow?.playerId !== pending.playerId) {
    return;
  }

  player.calledOne = true;
  state.oneWindow = undefined;
  pushLog(state, "one", `${player.nickname} called One.`, { kind: "one", actorId: player.id });
}

function closeOneWindowForPlayer(state: GameStateInternal, playerId: string): void {
  if (state.oneWindow?.playerId === playerId) {
    state.oneWindow = undefined;
  }

  if (state.pendingOneCall?.playerId === playerId) {
    state.pendingOneCall = undefined;
  }
  if (state.pendingOneCatch?.targetId === playerId) {
    state.pendingOneCatch = undefined;
  }
}

function hasPendingOneClaim(state: GameStateInternal, ownerId: string): boolean {
  return state.pendingOneCall?.playerId === ownerId || state.pendingOneCatch?.targetId === ownerId;
}

function ensureNoActiveOneWindow(state: GameStateInternal): void {
  if (!hasActiveOneWindow(state)) {
    return;
  }

  throw new GameError("one_window_active", "Resolve the One window first.");
}

function hasActiveOneWindow(state: GameStateInternal): boolean {
  const active = state.oneWindow;
  if (!active) {
    return false;
  }

  if (Date.now() > active.deadline && !hasPendingOneClaim(state, active.playerId)) {
    closeOneWindowForPlayer(state, active.playerId);
    return false;
  }

  return true;
}

function syncPlayerHandChange(state: GameStateInternal, player: PlayerState): void {
  player.cardCount = player.hand.length;

  if (player.hand.length !== 1) {
    player.calledOne = false;
    closeOneWindowForPlayer(state, player.id);
  }

  checkChaosEliminations(state);
}

function syncAllPlayerHands(state: GameStateInternal): void {
  for (const player of state.players) {
    player.cardCount = player.hand.length;
    if (player.hand.length !== 1) {
      player.calledOne = false;
      closeOneWindowForPlayer(state, player.id);
    }
  }
}

function checkChaosEliminations(state: GameStateInternal): boolean {
  if (state.settings.modeId !== "chaos" || state.phase !== "playing") {
    return false;
  }

  let changed = false;
  for (const player of state.players) {
    if (player.finishedRank || player.hand.length <= 25) {
      continue;
    }

    const bustedCount = player.hand.length;
    const now = Date.now();
    emitPresentation(state, {
      kind: "chaosBust",
      targetIds: [player.id],
      amount: bustedCount,
      startsAt: now,
      resolvesAt: now + CHAOS_BUST_PRESENTATION_MS
    });
    // Under the pile: a new top card would not match the active color, or the open one after a special.
    state.discardPile.unshift(...player.hand);
    player.hand = [];
    player.cardCount = 0;
    player.calledOne = false;
    player.drawnCardId = undefined;
    player.chaosBusted = true;
    player.finishedRank = (state.lastStandPlacements?.length ?? 0) + 1;
    closeOneWindowForPlayer(state, player.id);
    state.lastStandPlacements = [
      ...(state.lastStandPlacements ?? []),
      { playerId: player.id, rank: player.finishedRank, finishedAt: Date.now(), isLoser: true }
    ];
    pushLog(state, "round", `${player.nickname} busted out with ${bustedCount} cards.`);
    changed = true;
  }

  if (!changed) {
    return false;
  }

  const remaining = state.players.filter((player) => !player.finishedRank);
  if (remaining.length === 1) {
    completeRound(state, remaining[0]!.id);
    return true;
  }

  if (remaining.length === 0) {
    const winner = state.players
      .filter((player) => player.finishedRank)
      .sort((left, right) => (right.finishedRank ?? 0) - (left.finishedRank ?? 0))[0];
    if (winner) {
      completeRound(state, winner.id);
      return true;
    }
  }

  if (state.currentSeat !== undefined && findPlayerBySeat(state, state.currentSeat).finishedRank) {
    state.currentSeat = seatAfter(state, state.currentSeat);
  }
  return false;
}

function drawSyncLead(state: GameStateInternal): number {
  const maxPing = Math.max(...state.players.filter((player) => player.connected).map((player) => leadPing(player.ping)), 0);
  return Math.max(DRAW_NEXT_GAP_MS, Math.ceil(maxPing / 2) + DRAW_SYNC_EXTRA_MS);
}

function queueNormalDraw(state: GameStateInternal, player: PlayerState, automated: boolean): void {
  startPendingDraw(state, {
    playerId: player.id,
    reason: automated ? "autoplay" : "turn",
    mode: "auto",
    drawnCount: 0,
    remainingCount: 1,
    totalCount: 1,
    matchesFound: 0,
    revealedCards: [],
    continuation: { type: "normal", automated }
  });
}

function queueFixedDraw(
  state: GameStateInternal,
  player: PlayerState,
  count: number,
  reason: DrawReason,
  continuation: DrawContinuation
): void {
  if (player.finishedRank || count <= 0) {
    completeDrawContinuation(state, continuation, player);
    return;
  }
  startPendingDraw(state, {
    playerId: player.id,
    reason,
    mode: "auto",
    drawnCount: 0,
    remainingCount: count,
    totalCount: count,
    matchesFound: 0,
    revealedCards: [],
    continuation
  });
}

function queueColorHunt(
  state: GameStateInternal,
  player: PlayerState,
  targetColor: Color,
  requiredMatches: number,
  continuation: DrawContinuation
): void {
  const automatic = player.isBot || !player.connected || player.away;
  startPendingDraw(state, {
    playerId: player.id,
    reason: "colorHunt",
    mode: automatic ? "auto" : "choice",
    drawnCount: 0,
    targetColor,
    requiredMatches,
    matchesFound: 0,
    revealedCards: [],
    deadline: Date.now() + state.settings.turnTimeoutSec * 1000,
    continuation
  });
}

function startPendingDraw(state: GameStateInternal, pending: PendingDrawInternal): void {
  if (state.pendingDraw) {
    throw new GameError("draw_in_progress", "A draw reveal is already in progress.");
  }
  state.pendingDraw = pending;
  if (pending.continuation.type === "setDeadline" && pending.continuation.offenderId) {
    closeOneWindowForPlayer(state, pending.continuation.offenderId);
  }
  state.turnDeadline = undefined;
  state.autoPlayPendingAt = undefined;
  const amount = pending.totalCount ?? pending.requiredMatches ?? 1;
  const startsAt = Date.now() + drawSyncLead(state);
  emitPresentation(state, {
    kind: pending.reason === "turn" ? "draw" : "penalty",
    targetIds: [pending.playerId],
    amount,
    level: Math.min(8, Math.max(1, amount)),
    ...(pending.targetColor ? { color: pending.targetColor } : {}),
    startsAt,
    resolvesAt: startsAt + Math.max(1, amount) * (DRAW_REVEAL_DURATION_MS + DRAW_NEXT_GAP_MS) + DRAW_FINAL_SETTLE_MS
  });
  if (pending.mode === "auto") {
    scheduleNextPendingDraw(state);
  }
}

function scheduleNextPendingDraw(state: GameStateInternal): void {
  const pending = state.pendingDraw;
  if (!pending || pending.reveal || pending.settlesAt) return;
  const card = takeCard(state);
  if (!card) {
    pushLog(state, "round", "The draw pile ran out of cards.");
    if (pending.drawnCount > 0) beginPendingDrawSettle(state);
    else finishPendingDraw(state);
    return;
  }
  const startsAt = Date.now() + (pending.drawnCount === 0 ? drawSyncLead(state) : DRAW_NEXT_GAP_MS);
  state.drawEventSeq += 1;
  pending.reveal = {
    id: state.drawEventSeq,
    index: pending.drawnCount + 1,
    startsAt,
    revealsAt: startsAt + DRAW_REVEAL_FACE_AT_MS,
    resolvesAt: startsAt + DRAW_REVEAL_DURATION_MS,
    card
  };
}

export function chooseColorDraw(state: GameStateInternal, playerId: string, mode: Exclude<DrawMode, "choice">): void {
  ensurePlaying(state);
  const pending = state.pendingDraw;
  if (!pending || pending.reason !== "colorHunt" || pending.playerId !== playerId || pending.mode !== "choice") {
    throw new GameError("color_draw_unavailable", "There is no Wild Draw Color choice for this player.");
  }
  const player = findPlayer(state, playerId);
  ensurePlayerInteractive(player);
  pending.mode = mode;
  if (mode === "auto") scheduleNextPendingDraw(state);
}

export function drawColorCard(state: GameStateInternal, playerId: string): void {
  ensurePlaying(state);
  const pending = state.pendingDraw;
  if (!pending || pending.reason !== "colorHunt" || pending.playerId !== playerId || pending.mode !== "manual" || pending.reveal || pending.settlesAt) {
    throw new GameError("color_draw_unavailable", "Manual Wild Draw Color is not ready.");
  }
  ensurePlayerInteractive(findPlayer(state, playerId));
  scheduleNextPendingDraw(state);
}

export function resolvePendingDraw(state: GameStateInternal): boolean {
  const pending = state.pendingDraw;
  if (!pending) return false;
  if (state.phase !== "playing") {
    // The round ended mid-draw (e.g. a chaos bust eliminated everyone else);
    // letting the reveal keep ticking would run its continuation into the
    // round-end state and could complete the round a second time.
    state.pendingDraw = undefined;
    return true;
  }
  const drawer = state.players.find((player) => player.id === pending.playerId);
  if (drawer?.finishedRank && !pending.settlesAt) {
    // The drawer busted out mid-draw: stop dealing cards into a dead hand.
    // A card already revealed mid-flight goes back under the draw pile.
    if (pending.reveal) {
      state.drawPile.unshift(pending.reveal.card);
    }
    beginPendingDrawSettle(state);
    return true;
  }
  const now = Date.now();

  if (pending.settlesAt) {
    if (now < pending.settlesAt) return false;
    finishPendingDraw(state);
    return true;
  }

  if (!pending.reveal) {
    const target = findPlayer(state, pending.playerId);
    if ((pending.mode === "choice" || pending.mode === "manual") && (!target.connected || target.away)) {
      pending.mode = "auto";
      scheduleNextPendingDraw(state);
      return true;
    }
    if ((pending.mode === "choice" || pending.mode === "manual") && pending.deadline && now >= pending.deadline) {
      pending.mode = "auto";
      scheduleNextPendingDraw(state);
      return true;
    }
    if (pending.mode === "auto") {
      scheduleNextPendingDraw(state);
      return true;
    }
    return false;
  }

  if (now < pending.reveal.resolvesAt) return false;
  const player = findPlayer(state, pending.playerId);
  const card = pending.reveal.card;
  player.hand.push(card);
  pending.revealedCards.push(card);
  pending.drawnCount += 1;
  if (pending.remainingCount !== undefined) pending.remainingCount -= 1;
  if (pending.targetColor && card.color === pending.targetColor) pending.matchesFound += 1;
  if (pending.reason === "turn" || pending.reason === "autoplay") player.drawnCardId = card.id;
  delete pending.reveal;
  syncPlayerHandChange(state, player);

  const fixedComplete = pending.remainingCount !== undefined && pending.remainingCount <= 0;
  const colorComplete =
    pending.reason === "colorHunt" &&
    (pending.matchesFound >= (pending.requiredMatches ?? 1) || pending.drawnCount >= 600);
  if (fixedComplete || colorComplete) {
    beginPendingDrawSettle(state);
  } else if (pending.mode === "auto") {
    scheduleNextPendingDraw(state);
  }
  return true;
}

function beginPendingDrawSettle(state: GameStateInternal): void {
  const pending = state.pendingDraw;
  if (!pending || pending.settlesAt) return;
  pending.settlesAt = Date.now() + DRAW_FINAL_SETTLE_MS;
  delete pending.reveal;
}

function finishPendingDraw(state: GameStateInternal): void {
  const pending = state.pendingDraw;
  if (!pending) return;
  const player = findPlayer(state, pending.playerId);
  const continuation = pending.continuation;
  if (pending.reason === "colorHunt" && pending.targetColor) {
    pushLog(
      state,
      "draw",
      `${player.nickname} drew ${pending.drawnCount} cards to find ${pending.requiredMatches ?? 1} ${pending.targetColor} card${(pending.requiredMatches ?? 1) === 1 ? "" : "s"}.`
    );
  }
  state.pendingDraw = undefined;
  completeDrawContinuation(state, continuation, player);
}

function completeDrawContinuation(state: GameStateInternal, continuation: DrawContinuation, player: PlayerState): void {
  if (continuation.type === "finishWinner") {
    finishPlayerOrCompleteRound(state, continuation.winnerId);
    return;
  }
  if (continuation.type === "finishChaos") {
    finishPendingChaos(state, continuation.actorId, continuation.advance);
    return;
  }
  if (continuation.type === "normal") {
    const drawn = player.drawnCardId ? player.hand.find((card) => card.id === player.drawnCardId) : undefined;
    if (!drawn) {
      advanceTurn(state);
      return;
    }
    if (continuation.automated) {
      state.autoPlayPendingAt = Date.now();
      setTurnDeadline(state);
      return;
    }
    const discardTop = topDiscard(state);
    const activeColor = state.activeColor;
    const playable = Boolean(
      (activeColor || isAnyColorOpen(state, discardTop)) &&
        !(isNukeCountdownActive(state) && isNukeBlockedCard(drawn)) &&
        getMode(state.settings).isPlayable(drawn, {
          playerId: player.id,
          activeColor: activeColor ?? "red",
          discardTop,
          hand: player.hand,
          playerCount: activePlayers(state).length
        })
    );
    if (playable) {
      setTurnDeadline(state);
    } else {
      player.drawnCardId = undefined;
      advanceTurn(state);
    }
    return;
  }

  if (continuation.offenderId) {
    const offender = findPlayer(state, continuation.offenderId);
    if (offender.hand.length === 0) {
      finishPlayerOrCompleteRound(state, offender.id);
      return;
    }
    if (continuation.preserveOneState) {
      if (offender.hand.length !== 1) {
        offender.calledOne = false;
        closeOneWindowForPlayer(state, offender.id);
      }
    } else {
      updateOneWindowAfterPlay(state, offender);
    }
  }
  if (maybeCompleteLastStandRound(state)) return;
  if (state.phase === "playing") setTurnDeadline(state);
}

function takeCard(state: GameStateInternal): Card | undefined {
  if (state.drawPile.length === 0) {
    reshuffleDiscard(state);
  }

  if (state.drawPile.length === 0) {
    addFreshDeck(state);
  }

  return state.drawPile.pop();
}

// Every card can end up in players' hands with nothing left to recycle from.
// Add a fresh mode-specific box with a unique deck index instead of stalling.
function addFreshDeck(state: GameStateInternal): void {
  const inPlay = [
    ...state.drawPile,
    ...state.discardPile,
    ...state.players.flatMap((player) => player.hand),
    ...(state.pendingDraw?.reveal ? [state.pendingDraw.reveal.card] : []),
    ...(state.pendingChaos?.affectedCards ?? []),
    ...(state.pendingChaos?.playedCards ?? [])
  ];
  const nextDeckIndex = inPlay.reduce((max, item) => Math.max(max, item.deckIndex), -1) + 1;

  const fresh =
    state.settings.modeId === "flip"
      ? buildFlipDeckBox(nextDeckIndex)
      : state.settings.modeId === "chaos"
        ? chaosMode.buildDeck(state.players.length, 1, state.settings.modeOptions).map((card) => ({
            ...card,
            deckIndex: nextDeckIndex,
            id: `${nextDeckIndex}-${card.id}`
          }))
        : buildSingleDeck(nextDeckIndex);
  if (state.settings.modeId === "flip") {
    for (const card of fresh) applyFlipSide(card, state.flipSide ?? "light");
  }
  state.drawPile = shuffleCards(fresh);
  pushLog(state, "round", `A fresh deck of ${fresh.length} cards was added to the draw pile.`);
}

// Only used while dealing, where the deck can never run dry (10 × 7 + 1 < 108).
function drawOne(state: GameStateInternal): Card {
  const card = takeCard(state);
  if (!card) {
    throw new GameError("empty_deck", "No cards are available to draw.");
  }

  return card;
}

function ensureDealing(state: GameStateInternal): RoundDealState {
  if (state.phase !== "dealing" || !state.roundDeal) {
    throw new GameError("not_dealing", "The round is not currently being dealt.");
  }

  return state.roundDeal;
}

function ensureRoundDealer(state: GameStateInternal, playerId: string): RoundDealState {
  const deal = ensureDealing(state);
  syncRoundDealer(state);
  if (!deal.dealerPlayerId || deal.dealerPlayerId !== playerId) {
    throw new GameError("not_dealer", "Only the assigned dealer can do that.");
  }
  const dealer = findPlayer(state, playerId);
  ensurePlayerInteractive(dealer);
  return deal;
}

function syncRoundDealer(state: GameStateInternal): boolean {
  const deal = state.roundDeal;
  if (state.phase !== "dealing" || !deal || !isLastStand(state)) {
    return false;
  }

  const current = deal.dealerPlayerId ? state.players.find((player) => player.id === deal.dealerPlayerId) : undefined;
  if (current && canDeal(current)) {
    return false;
  }

  const replacement =
    state.players.find((player) => player.isHost && canDeal(player)) ??
    sortedPlayers(state).find(canDeal);
  const nextId = replacement?.id;
  if (nextId === deal.dealerPlayerId) {
    return false;
  }

  if (nextId) {
    deal.dealerPlayerId = nextId;
  } else {
    delete deal.dealerPlayerId;
  }
  if (!deal.event) {
    if (nextId) {
      deal.inactivityDeadline = Date.now() + DEAL_INACTIVITY_MS;
    } else {
      delete deal.inactivityDeadline;
    }
  }
  if (replacement) {
    pushLog(state, "deal", `${replacement.nickname} is now the dealer.`);
  }
  return true;
}

function scheduleAutoDeal(state: GameStateInternal): void {
  const deal = ensureDealing(state);
  if (deal.event || state.dealQueue) {
    return;
  }

  const players = sortedPlayers(state);
  const starterIndex = Math.max(0, players.findIndex((player) => player.id === deal.firstPlayerId));
  const ordered = players.map((_, index) => players[(starterIndex + index) % players.length]!);
  const counts = new Map(players.map((player) => [player.id, player.hand.length]));
  const targets: string[] = [];

  while ([...counts.values()].some((count) => count < deal.cardsPerPlayer)) {
    for (const player of ordered) {
      const count = counts.get(player.id) ?? 0;
      if (count >= deal.cardsPerPlayer) {
        continue;
      }
      targets.push(player.id);
      counts.set(player.id, count + 1);
    }
  }

  if (targets.length === 0) {
    scheduleOpeningCard(state);
    return;
  }

  deal.stage = "auto";
  scheduleDealSequence(state, targets, true);
}

function scheduleDealSequence(state: GameStateInternal, targetPlayerIds: string[], adaptive: boolean): void {
  const deal = ensureDealing(state);
  const cards = targetPlayerIds.map(() => drawOne(state));
  const startsAt = Date.now() + dealSyncLead(state);
  const targetDuration = Math.min(
    AUTO_DEAL_MAX_DURATION_MS,
    Math.max(AUTO_DEAL_MIN_DURATION_MS, targetPlayerIds.length * AUTO_DEAL_BASE_INTERVAL_MS)
  );
  const cardIntervalMs = adaptive && targetPlayerIds.length > 1
    ? Math.max(50, Math.round(targetDuration / targetPlayerIds.length))
    : 0;
  const resolvesAt = startsAt + (targetPlayerIds.length - 1) * cardIntervalMs + DEAL_FLIGHT_DURATION_MS;
  const event: RoundDealEvent = {
    id: nextDealEventId(state),
    kind: "deal",
    targetPlayerIds,
    startsAt,
    cardIntervalMs,
    resolvesAt
  };

  state.dealQueue = { cards, targetPlayerIds, nextIndex: 0 };
  deal.event = event;
  delete deal.inactivityDeadline;
  emitPresentation(state, {
    kind: "deal",
    targetIds: [...new Set(targetPlayerIds)],
    amount: targetPlayerIds.length,
    startsAt,
    resolvesAt
  });
}

function scheduleOpeningCard(state: GameStateInternal): void {
  const deal = ensureDealing(state);
  let safeIndex = -1;
  for (let index = state.drawPile.length - 1; index >= 0; index -= 1) {
    if (!isUnsafeOpeningCard(state.drawPile[index]!)) {
      safeIndex = index;
      break;
    }
  }
  const opener = safeIndex >= 0 ? state.drawPile.splice(safeIndex, 1)[0]! : drawOne(state);

  deal.stage = "opening";
  delete deal.inactivityDeadline;
  const startsAt = Date.now() + dealSyncLead(state);
  deal.event = {
    id: nextDealEventId(state),
    kind: "opening",
    card: opener,
    startsAt,
    resolvesAt: startsAt + OPENING_DURATION_MS
  };
  emitPresentation(state, {
    kind: "cardPlayed",
    cardValue: opener.value,
    ...(opener.color ? { color: opener.color } : {}),
    startsAt,
    resolvesAt: deal.event.resolvesAt
  });
}

function isUnsafeOpeningCard(card: Card): boolean {
  return card.color === null || card.value === "throwup";
}

function syncDealProgress(state: GameStateInternal): void {
  const deal = ensureDealing(state);
  deal.readyPlayerCount = state.players.filter((player) => player.hand.length >= deal.cardsPerPlayer).length;
}

function dealSyncLead(state: GameStateInternal): number {
  const maxPing = Math.max(...state.players.filter(isAvailablePlayer).map((player) => leadPing(player.ping)), 0);
  return Math.max(DEAL_SYNC_MIN_LEAD_MS, Math.ceil(maxPing / 2) + DEAL_SYNC_EXTRA_MS);
}

function nextDealEventId(state: GameStateInternal): number {
  state.dealEventSeq += 1;
  return state.dealEventSeq;
}

function reshuffleDiscard(state: GameStateInternal): void {
  if (state.discardPile.length <= 1) {
    return;
  }

  const top = state.discardPile.pop()!;
  state.drawPile = shuffleCards(state.discardPile);
  state.discardPile = [top];
  pushLog(state, "round", "Discard pile was shuffled into the draw pile.");
}

function advanceTurn(state: GameStateInternal, skippedPlayers = 0): void {
  state.currentSeat = seatAfter(state, state.currentSeat, skippedPlayers + 1);
  state.autoPlayPendingAt = undefined;
  setTurnDeadline(state);
}

function hasTwoAvailablePlayers(state: GameStateInternal): boolean {
  const players = state.players;
  let availableCount = 0;
  let hasBot = false;
  // Someone who already finished still watches the end of a round, so they keep the bots playing.
  let personPresent = false;
  for (let i = 0; i < players.length; i += 1) {
    const player = players[i]!;
    if (player.isBot) hasBot = true;
    if (!player.connected || player.away) continue;
    if (!player.isBot) personPresent = true;
    if (!player.finishedRank) availableCount += 1;
  }
  return availableCount >= 2 && (personPresent || !hasBot);
}

function activePlayerCount(state: GameStateInternal): number {
  const players = state.players;
  if (state.phase !== "playing" || (!isLastStand(state) && state.settings.modeId !== "chaos")) {
    return players.length;
  }
  let count = 0;
  for (let i = 0; i < players.length; i += 1) {
    if (!players[i]!.finishedRank) count += 1;
  }
  return count;
}

function seatAfter(state: GameStateInternal, seat: number, steps = 1): number {
  const players = activePlayers(state);
  const len = players.length;
  if (len === 0) {
    return sortedPlayers(state)[0]?.seat ?? 0;
  }

  let index = -1;
  if (seat >= 0 && seat < len && players[seat]!.seat === seat) {
    index = seat;
  } else {
    for (let i = 0; i < len; i += 1) {
      if (players[i]!.seat === seat) {
        index = i;
        break;
      }
    }
  }
  if (index < 0) {
    if (state.direction === 1) {
      for (let i = 0; i < len; i += 1) {
        if (players[i]!.seat > seat) return players[i]!.seat;
      }
      return players[0]!.seat;
    }
    for (let i = len - 1; i >= 0; i -= 1) {
      if (players[i]!.seat < seat) return players[i]!.seat;
    }
    return players[len - 1]!.seat;
  }

  const nextIndex = (index + state.direction * steps + len * steps) % len;
  return players[nextIndex]!.seat;
}

function sortedPlayers(state: GameStateInternal): PlayerState[] {
  // Maintained in ascending seat order on insert; verify in O(N) only if a test mutates seats directly.
  for (let i = 1; i < state.players.length; i += 1) {
    if (state.players[i - 1]!.seat > state.players[i]!.seat) {
      return [...state.players].sort((a, b) => a.seat - b.seat);
    }
  }
  return state.players;
}

function activePlayers(state: GameStateInternal): PlayerState[] {
  const players = sortedPlayers(state);
  if (state.phase !== "playing") {
    return players;
  }

  if (isLastStand(state) || state.settings.modeId === "chaos") {
    return players.filter((player) => !player.finishedRank);
  }

  return players;
}

function isLastStand(state: GameStateInternal): boolean {
  return state.settings.scoreTarget === "lastStand";
}

function sortedViewers(state: GameStateInternal): ViewerState[] {
  return [...state.viewers].sort((a, b) => a.nickname.localeCompare(b.nickname));
}

// Always a copy: dealing progress edits the live object in place.
function withoutVerdict<T extends { guilty?: boolean }>(pending: T): Omit<T, "guilty"> {
  const { guilty: _guilty, ...visible } = pending;
  return visible;
}

function publicRoundDeal(deal: RoundDealState): RoundDealState {
  if (!deal.event) return { ...deal };
  const event = deal.event.kind === "opening" ? { ...deal.event, card: publicCard(deal.event.card) } : { ...deal.event };
  return { ...deal, event };
}

function buildSharedPendingChaosBase(state: GameStateInternal, pending: PendingChaosInternal): PendingChaosState {
  const revealedHands =
    pending.kind === "peek" && pending.phase === "reveal"
      ? Object.fromEntries(activePlayers(state).map((player) => [player.id, player.hand.map(chaosSelectableCard)]))
      : undefined;

  return {
    id: pending.id,
    kind: pending.kind,
    phase: pending.phase,
    actorId: pending.actorId,
    ...(pending.targetId ? { targetId: pending.targetId } : {}),
    ...(pending.chooserId ? { chooserId: pending.chooserId } : {}),
    ...(pending.eligibleTargetIds ? { eligibleTargetIds: pending.eligibleTargetIds } : {}),
    ...(revealedHands ? { revealedHands } : {}),
    ...(pending.affectedCards ? { affectedCards: pending.affectedCards.map(publicCard) } : {}),
    ...(pending.playedCards ? { collectedCards: pending.playedCards.map(publicCard) } : {}),
    ...(pending.autoTargetIds ? { autoTargetIds: pending.autoTargetIds } : {}),
    ...(pending.countdownEndsAt ? { countdownEndsAt: pending.countdownEndsAt } : {}),
    ...(pending.detonationEndsAt ? { detonationEndsAt: pending.detonationEndsAt } : {}),
    ...(pending.punishedPlayerId ? { punishedPlayerId: pending.punishedPlayerId } : {}),
    startsAt: pending.startsAt,
    ...(pending.resolvesAt ? { resolvesAt: pending.resolvesAt } : {})
  };
}

export function chaosSelectableCard(card: Card): ChaosSelectableCard {
  return {
    id: card.id,
    trackingId: card.id,
    color: card.color,
    value: card.value,
    ...(card.side ? { side: card.side } : {})
  };
}

function publicPendingDraw(state: GameStateInternal, pending: PendingDrawInternal, viewerId?: string): PendingDrawState {
  const reveal = pending.reveal;
  const visible = reveal
    ? viewerId === pending.playerId
      ? visibleCardFace(reveal.card)
      : state.settings.modeId === "flip" && state.flipSide
        ? oppositeCardFace(reveal.card, state.flipSide)
        : undefined
    : undefined;
  const revealedCards: VisibleCardFace[] = [];
  for (const card of pending.revealedCards) {
    if (viewerId === pending.playerId) {
      revealedCards.push(visibleCardFace(card));
      continue;
    }
    if (state.settings.modeId === "flip" && state.flipSide) {
      const face = oppositeCardFace(card, state.flipSide);
      if (face) revealedCards.push({ color: face.color, value: face.value, ...(face.side ? { side: face.side } : {}) });
    }
  }
  return {
    playerId: pending.playerId,
    reason: pending.reason,
    mode: pending.mode,
    drawnCount: pending.drawnCount,
    ...(pending.totalCount !== undefined ? { totalCount: pending.totalCount } : {}),
    ...(pending.targetColor ? { targetColor: pending.targetColor } : {}),
    ...(pending.requiredMatches !== undefined ? { requiredMatches: pending.requiredMatches } : {}),
    ...(pending.reason === "colorHunt" ? { matchesFound: pending.matchesFound } : {}),
    ...(pending.deadline ? { deadline: pending.deadline } : {}),
    ...(revealedCards.length > 0 ? { revealedCards } : {}),
    ...(pending.settlesAt ? { settlesAt: pending.settlesAt } : {}),
    ...(reveal
      ? {
          reveal: {
            id: reveal.id,
            index: reveal.index,
            startsAt: reveal.startsAt,
            revealsAt: reveal.revealsAt,
            resolvesAt: reveal.resolvesAt,
            ...(visible
              ? { visibleCard: { color: visible.color, value: visible.value, ...(visible.side ? { side: visible.side } : {}) } }
              : {})
          }
        }
      : {})
  };
}

function connectPlayer(state: GameStateInternal, player: PlayerState): void {
  const wasConnected = player.connected;
  player.connected = true;
  player.away = false;
  player.missedDisconnectedTurns = 0;
  player.autoPlay = false;
  syncPauseState(state);
  syncRoundDealer(state);
  if (!wasConnected) {
    pushLog(state, "room", `${player.nickname} reconnected.`);
  }
}

function cleanupDisconnectedParticipants(state: GameStateInternal): void {
  const removedPlayerIds = new Set(
    state.players.filter((player) => !player.connected && !player.away).map((player) => player.id)
  );
  const removedViewerIds = new Set(state.viewers.filter((viewer) => !viewer.connected).map((viewer) => viewer.id));

  if (removedPlayerIds.size === 0 && removedViewerIds.size === 0) {
    return;
  }

  state.players = state.players.filter((player) => !removedPlayerIds.has(player.id));
  state.viewers = state.viewers.filter((viewer) => !removedViewerIds.has(viewer.id));
  assignHost(state);
  pushLog(state, "room", "Disconnected participants were removed from the room.");
}

function promoteWaitingPlayers(state: GameStateInternal): void {
  if (!state.settings.allowMidGameJoin) {
    return;
  }

  const waiting = state.viewers.filter((viewer) => viewer.role === "waiting" && viewer.connected);
  for (const viewer of waiting) {
    if (state.players.length >= state.settings.maxPlayers && !dropLastBot(state)) {
      return;
    }

    const team = state.settings.teamsEnabled ? smallerTeam(state.players) : undefined;
    const partner = team === undefined ? undefined : state.players.find((player) => player.team === team);
    state.players.push({
      id: viewer.id,
      nickname: viewer.nickname,
      avatarId: viewer.avatarId,
      seat: nextOpenSeat(state),
      cardCount: 0,
      // Partners always share one score, also when one of them is replaced.
      score: partner?.score ?? 0,
      connected: true,
      away: false,
      isHost: false,
      ready: false,
      calledOne: false,
      autoPlay: false,
      missedDisconnectedTurns: 0,
      ping: 0,
      ...(team !== undefined ? { team } : {}),
      hand: [],
      resumeToken: createResumeToken(state)
    });
    state.viewers = state.viewers.filter((item) => item.id !== viewer.id);
    pushLog(state, "room", `${viewer.nickname} joined the next round.`);
  }

  state.players.sort((a, b) => a.seat - b.seat);
  syncDeckBoxMinimum(state);
  assignHost(state);
}

function rebindPlayerSession(state: GameStateInternal, oldId: string, newId: string): void {
  if (oldId === newId) return;

  const swap = <T extends object, K extends keyof T>(obj: T | undefined, ...keys: K[]): void => {
    if (!obj) return;
    for (const key of keys) {
      if (obj[key] === oldId) (obj as Record<K, unknown>)[key] = newId;
    }
  };
  const swapIds = (ids: string[] | undefined): string[] | undefined =>
    ids ? ids.map((id) => (id === oldId ? newId : id)) : undefined;

  findPlayer(state, oldId).id = newId;
  state.viewers = state.viewers.filter((viewer) => viewer.id !== newId);

  swap(state.pendingChallenge, "offenderId", "challengerId");
  swap(state.oneWindow, "playerId");
  swap(state.pendingOneCall, "playerId");
  swap(state.pendingOneCatch, "catcherId", "targetId");
  swap(state.pendingStack, "targetPlayerId", "offenderId", "roundWinnerId");
  swap(state.pendingBatchPlay, "playerId");
  swap(state.pendingFlip, "playerId");
  swap(state.roundDeal, "dealerPlayerId", "firstPlayerId");
  swap(state, "roundWinnerId", "gameWinnerId");

  if (state.pendingChaos) {
    swap(state.pendingChaos, "actorId", "targetId", "chooserId", "punishedPlayerId");
    if (state.pendingChaos.eligibleTargetIds) {
      state.pendingChaos.eligibleTargetIds = swapIds(state.pendingChaos.eligibleTargetIds)!;
    }
    if (state.pendingChaos.autoTargetIds) {
      state.pendingChaos.autoTargetIds = swapIds(state.pendingChaos.autoTargetIds)!;
    }
  }

  if (state.pendingHandSwap) {
    swap(state.pendingHandSwap, "actorId", "targetId");
    if (state.pendingHandSwap.eligibleTargetIds) {
      state.pendingHandSwap.eligibleTargetIds = swapIds(state.pendingHandSwap.eligibleTargetIds)!;
    }
  }

  if (state.pendingDraw) {
    swap(state.pendingDraw, "playerId");
    const cont = state.pendingDraw.continuation;
    if (cont.type === "finishChaos") swap(cont, "actorId");
    else if (cont.type === "setDeadline") swap(cont, "offenderId");
    else if (cont.type === "finishWinner") swap(cont, "winnerId");
  }

  if (state.roundDeal?.event?.kind === "shuffle") swap(state.roundDeal.event, "playerId");
  if (state.roundDeal?.event?.kind === "deal") {
    state.roundDeal.event.targetPlayerIds = swapIds(state.roundDeal.event.targetPlayerIds)!;
  }
  if (state.dealQueue) {
    state.dealQueue.targetPlayerIds = swapIds(state.dealQueue.targetPlayerIds)!;
  }

  if (state.lastStandPlacements) {
    state.lastStandPlacements = state.lastStandPlacements.map((placement) =>
      placement.playerId === oldId ? { ...placement, playerId: newId } : placement
    );
  }
  if (state.roundScore) {
    state.roundScore = {
      ...state.roundScore,
      winnerId: state.roundScore.winnerId === oldId ? newId : state.roundScore.winnerId,
      players: state.roundScore.players.map((entry) =>
        entry.playerId === oldId ? { ...entry, playerId: newId } : entry
      )
    };
  }
}

function createResumeToken(state: GameStateInternal): string {
  let token = randomBytes(RESUME_TOKEN_BYTES).toString("base64url");
  const existing = new Set(state.players.map((player) => player.resumeToken));

  while (existing.has(token)) {
    token = randomBytes(RESUME_TOKEN_BYTES).toString("base64url");
  }

  return token;
}

function requiredDeckBoxes(playerCount: number, modeId: RoomSettings["modeId"] = "standard"): number {
  return Math.max(modeId === "chaos" ? 2 : 1, Math.ceil(playerCount / 4));
}

function syncDeckBoxMinimum(state: GameStateInternal): void {
  const deckBoxes = Math.max(state.settings.deckBoxes, requiredDeckBoxes(state.players.length, state.settings.modeId));
  if (deckBoxes !== state.settings.deckBoxes) {
    // Replaced, not edited: delta frames detect settings changes by reference.
    state.settings = { ...state.settings, deckBoxes };
  }
}

function smallerTeam(players: PlayerState[]): Team {
  const count = (team: Team): number => players.filter((player) => player.team === team).length;
  return count(1) < count(0) ? 1 : 0;
}

function assignLobbyTeams(state: GameStateInternal): void {
  for (const player of state.players) {
    delete player.team;
  }
  if (!state.settings.teamsEnabled) {
    return;
  }
  for (const player of sortedPlayers(state)) {
    player.team = smallerTeam(state.players);
  }
}

// Checked against the table as startRound would leave it, so a refused start changes nothing.
function ensureTeamsReady(state: GameStateInternal): void {
  const staying = state.players.filter((player) => player.connected || player.away);
  const joining =
    state.phase === "roundEnd" && state.settings.allowMidGameJoin
      ? state.viewers.filter((viewer) => viewer.role === "waiting" && viewer.connected).length
      : 0;
  if (Math.min(staying.length + joining, state.settings.maxPlayers) !== TEAM_PLAYER_COUNT) {
    throw new GameError("teams_need_four", "Team play needs exactly four players.");
  }

  const fullest = Math.max(...([0, 1] as const).map((team) => staying.filter((player) => player.team === team).length));
  if (fullest > TEAM_PLAYER_COUNT / 2) {
    throw new GameError("teams_unbalanced", "Each team needs two players.");
  }
}

function reseatTeams(state: GameStateInternal): void {
  const players = sortedPlayers(state);
  const leading = players.filter((player) => player.team === players[0]!.team);
  const trailing = players.filter((player) => player.team !== players[0]!.team);
  state.players = leading.flatMap((player, index) => [player, trailing[index]!]);
  state.players.forEach((player, seat) => {
    player.seat = seat;
  });
}

function markMissedDisconnectedTurn(state: GameStateInternal, player: PlayerState): void {
  if (player.connected || player.finishedRank) {
    return;
  }

  player.missedDisconnectedTurns += 1;
}

function syncAbsentAutomation(state: GameStateInternal, player: PlayerState): void {
  player.autoPlay = (!player.connected || player.away) && state.settings.absentPlayerAction !== "none";
}

function autoPlaysCards(state: GameStateInternal, player: PlayerState): boolean {
  return Boolean(player.isBot) || state.settings.absentPlayerAction === "autoplay";
}

function isAutoControllable(state: GameStateInternal, player: PlayerState): boolean {
  if (player.isBot) return !player.finishedRank;
  return state.settings.absentPlayerAction !== "none" && player.autoPlay && !player.finishedRank && (!player.connected || player.away);
}

function autoActionDelayElapsed(state: GameStateInternal): boolean {
  const now = Date.now();
  if (state.autoPlayPendingAt === undefined) {
    state.autoPlayPendingAt = now;
    return false;
  }

  if (now - state.autoPlayPendingAt < AUTO_ACTION_DELAY_MS) {
    return false;
  }

  state.autoPlayPendingAt = undefined;
  return true;
}

function autoDrawTurn(state: GameStateInternal, player: PlayerState): void {
  if (!player.drawnCardId) {
    drawCard(state, player.id, true);
    if (player.drawnCardId) {
      state.autoPlayPendingAt = Date.now();
    }
    return;
  }

  player.drawnCardId = undefined;
  pushLog(state, "draw", `${player.nickname} ${player.isBot ? "passed after drawing" : `auto-passed ${autoPlayReason(player)}`}.`);
  advanceTurn(state);
}

function autoPlayTurn(state: GameStateInternal, player: PlayerState): void {
  if (player.finishedRank) {
    advanceTurn(state);
    return;
  }

  // Normal turn: play the best matching card if one exists.
  if (!player.drawnCardId) {
    const pick = pickAutoPlay(state, player);
    if (pick) {
      playCard(state, player.id, pick.cardId, pick.declaredColor, true);
      return;
    }

    // Nothing playable: pull one card and leave it pending so every client can
    // show the draw before the follow-up play or pass.
    drawCard(state, player.id, true);
    if (player.drawnCardId) {
      state.autoPlayPendingAt = Date.now();
    }
    return;
  }

  const drawn = player.hand.find((item) => item.id === player.drawnCardId);
  if (drawn && autoCardPlayable(state, player, drawn)) {
    const declaredColor = needsDeclaredColor(drawn) ? chooseAutoColor(state, player, drawn.id) : undefined;
    playCard(state, player.id, player.drawnCardId, declaredColor, true);
    return;
  }

  player.drawnCardId = undefined;
  pushLog(state, "draw", `${player.nickname} ${player.isBot ? "passed after drawing" : `auto-passed ${autoPlayReason(player)}`}.`);
  advanceTurn(state);
}

function pickAutoPlay(
  state: GameStateInternal,
  player: PlayerState
): { cardId: string; declaredColor?: Color } | undefined {
  const playable = player.hand.filter((card) => autoCardPlayable(state, player, card));
  if (playable.length === 0) {
    return undefined;
  }

  // Conserve wilds: prefer colored matches, then Wild, then penalty Wilds.
  const rank = (card: Card): number => (["wild3", "wild4", "wildColor"].includes(String(card.value)) ? 2 : card.value === "wild" ? 1 : 0);
  const chosen = [...playable].sort((a, b) => rank(a) - rank(b))[0]!;
  return {
    cardId: chosen.id,
    ...(needsDeclaredColor(chosen) ? { declaredColor: chooseAutoColor(state, player, chosen.id) } : {})
  };
}

function autoCardPlayable(state: GameStateInternal, player: PlayerState, card: Card): boolean {
  const discardTop = topDiscard(state);
  const activeColor = state.activeColor;
  if (!activeColor && !isAnyColorOpen(state, discardTop)) {
    return false;
  }
  if (isNukeCountdownActive(state) && isNukeBlockedCard(card)) {
    return false;
  }

  return getMode(state.settings).isPlayable(card, {
    playerId: player.id,
    activeColor: activeColor ?? "red",
    discardTop,
    hand: player.hand,
    playerCount: activePlayers(state).length
  });
}

function autoStackCardId(state: GameStateInternal, player: PlayerState, stack: PendingStack): string | undefined {
  const answer =
    player.hand.find((card) => canStackCard(state, card, stack)) ??
    player.hand.find((card) => canAnswerStack(state, card, stack));
  return answer?.id;
}

function chooseAutoColor(state: GameStateInternal, player: PlayerState, excludeCardId?: string): Color {
  const counts = new Map<Color, number>();
  for (const card of player.hand) {
    if (card.id === excludeCardId || !card.color) {
      continue;
    }
    counts.set(card.color, (counts.get(card.color) ?? 0) + 1);
  }

  let best: Color | undefined;
  let bestCount = 0;
  for (const color of modeColors(state)) {
    const count = counts.get(color) ?? 0;
    if (count > bestCount) {
      bestCount = count;
      best = color;
    }
  }

  return best ?? randomColor(state);
}

function autoPlayReason(player: PlayerState): string {
  return player.away ? "while away" : "while disconnected";
}

function viewerRoleLabel(role: Exclude<ParticipantRole, "player">): string {
  return role === "waiting" ? "a waiting player" : "a spectator";
}

function findPlayer(state: GameStateInternal, id: string): PlayerState {
  const player = findPlayerFast(state, id);
  if (!player) {
    throw new GameError("player_not_found", "Player was not found.");
  }

  return player;
}

function findPlayerBySeat(state: GameStateInternal, seat: number): PlayerState {
  const player = findPlayerBySeatFast(state, seat);
  if (!player) {
    throw new GameError("player_not_found", "Player was not found.");
  }

  return player;
}

function currentPlayer(state: GameStateInternal): PlayerState {
  const player = findPlayerBySeat(state, state.currentSeat);
  if (!player.finishedRank) {
    return player;
  }

  state.currentSeat = seatAfter(state, player.seat);
  return findPlayerBySeat(state, state.currentSeat);
}

/** For a host whose reconnect grace is over; without one nobody could start the next round. */
export function handOverHost(state: GameStateInternal, leavingId: string): boolean {
  const host = state.players.find((player) => player.isHost);
  if (!host || host.id !== leavingId || host.connected) {
    return false;
  }
  const people = state.players.filter((player) => !player.isBot);
  const heir = people.find((player) => player.connected && !player.away) ?? people.find((player) => player.connected);
  if (!heir) {
    return false;
  }

  host.isHost = false;
  heir.isHost = true;
  pushLog(state, "room", `${heir.nickname} is now the host.`);
  return true;
}

function assignHost(state: GameStateInternal): void {
  if (state.players.some((player) => player.isHost)) {
    return;
  }

  for (const player of state.players) {
    player.isHost = false;
  }

  const people = state.players.filter((player) => !player.isBot);
  const nextHost = people.find((player) => player.connected && !player.away) ?? people.find((player) => player.connected) ?? people[0];
  if (nextHost) {
    nextHost.isHost = true;
    pushLog(state, "room", `${nextHost.nickname} is now the host.`);
  }
}

function nextOpenSeat(state: GameStateInternal): number {
  const taken = new Set(state.players.map((player) => player.seat));
  for (let seat = 0; seat < state.settings.maxPlayers; seat += 1) {
    if (!taken.has(seat)) {
      return seat;
    }
  }

  return state.players.length;
}

function topDiscard(state: GameStateInternal): Card {
  const card = state.discardPile.at(-1);
  if (!card) {
    throw new GameError("missing_discard", "Discard pile is empty.");
  }

  return card;
}

function modeColors(state: GameStateInternal): readonly Color[] {
  if (state.settings.modeId !== "flip") return LIGHT_COLORS;
  return flipColors(state.flipSide ?? "light");
}

function randomColor(state: GameStateInternal): Color {
  const colors = modeColors(state);
  return colors[Math.floor(Math.random() * colors.length)]!;
}

function setTurnDeadline(state: GameStateInternal): void {
  if (state.pendingBatchPlay || state.pendingFlip || state.pendingDraw || effectBlocksActions(state)) {
    state.turnDeadline = undefined;
    return;
  }

  const pause = syncPauseState(state);
  if (pause.paused) {
    return;
  }

  state.turnDeadline = Date.now() + state.settings.turnTimeoutSec * 1000;
}

function syncPauseState(state: GameStateInternal): { paused: boolean; changed: boolean } {
  if (state.phase !== "playing") {
    const changed = Boolean(state.pauseReason);
    state.pauseReason = undefined;
    return { paused: false, changed };
  }

  const resolvingLastStandFinish =
    isLastStand(state) &&
    activePlayerCount(state) <= 1 &&
    Boolean(state.pendingChallenge || state.pendingStack || state.pendingDraw || state.pendingChaos || state.pendingHandSwap);
  if (resolvingLastStandFinish) {
    const changed = Boolean(state.pauseReason);
    state.pauseReason = undefined;
    return { paused: false, changed };
  }

  if (!hasTwoAvailablePlayers(state)) {
    const changed = state.pauseReason !== "notEnoughAvailablePlayers" || state.turnDeadline !== undefined;
    if (!state.pauseReason) {
      pushLog(state, "room", "Game paused until at least two active players return.", { kind: "pause" });
    }
    state.pauseReason = "notEnoughAvailablePlayers";
    state.turnDeadline = undefined;
    return { paused: true, changed };
  }

  if (state.pauseReason) {
    state.pauseReason = undefined;
    const current = currentPlayer(state);
    // A running effect moves the seat itself, and a penalty or challenge belongs to its target even while absent.
    const seatIsBound =
      state.pendingBatchPlay ||
      state.pendingFlip ||
      state.pendingDraw ||
      state.pendingStack ||
      state.pendingChallenge ||
      effectBlocksActions(state);
    if (!seatIsBound && !isAvailablePlayer(current)) {
      current.drawnCardId = undefined;
      state.currentSeat = nextAvailableSeatAfter(state, state.currentSeat);
    }
    state.turnDeadline = Date.now() + state.settings.turnTimeoutSec * 1000;
    if (state.pendingHandSwap) {
      resumeHandSwap(state, state.pendingHandSwap);
    }
    pushLog(state, "room", "Game resumed.", { kind: "resume" });
    return { paused: false, changed: true };
  }

  return { paused: false, changed: false };
}

// A choice cut short by the pause gets its full time again.
function resumeHandSwap(state: GameStateInternal, pending: PendingHandSwapState): void {
  if (pending.phase === "moving") {
    state.turnDeadline = undefined;
    return;
  }
  pending.resolvesAt = Date.now() + CHAOS_CHOICE_MS;
  state.turnDeadline = pending.resolvesAt;
}

function availablePlayers(state: GameStateInternal): PlayerState[] {
  return activePlayers(state).filter(isAvailablePlayer);
}

function isAvailablePlayer(player: PlayerState): boolean {
  return player.connected && !player.away && !player.finishedRank;
}

/** Dealing by hand is a person's job; a bot dealer would only run into the inactivity timer. */
function canDeal(player: PlayerState): boolean {
  return isAvailablePlayer(player) && !player.isBot;
}

function nextAvailableSeatAfter(state: GameStateInternal, seat: number): number {
  const players = availablePlayers(state);
  if (players.length === 0) {
    return seat;
  }

  const ordered = state.direction === 1 ? players : [...players].reverse();
  const next = ordered.find((player) => (state.direction === 1 ? player.seat > seat : player.seat < seat));
  return (next ?? ordered[0])!.seat;
}

function ensurePlaying(state: GameStateInternal): void {
  if (state.phase !== "playing") {
    throw new GameError("not_playing", "The game is not currently playing.");
  }
}

function ensureNotPaused(state: GameStateInternal): void {
  if (syncPauseState(state).paused) {
    throw new GameError("game_paused", "The game is paused until at least two active players return.");
  }
}

function ensurePlayerInRound(player: PlayerState): void {
  if (player.finishedRank) {
    throw new GameError("round_finished", "You have already finished this round.");
  }
}

function ensurePlayerInteractive(player: PlayerState): void {
  if (!player.connected || player.away) {
    throw new GameError("player_away", "You are away from the table.");
  }
}

function ensureNoPendingChallenge(state: GameStateInternal): void {
  if (state.pendingChallenge) {
    throw new GameError("pending_challenge", "Resolve the Wild Draw Four challenge first.");
  }
}

function ensureNoPendingOneCall(state: GameStateInternal): void {
  if (state.pendingOneCatch) {
    throw new GameError("one_call_pending", "A Catch is still being resolved.");
  }
  const pending = state.pendingOneCall;
  if (!pending) {
    return;
  }

  if (Date.now() >= pending.resolvesAt) {
    finalizePendingOneCall(state);
    return;
  }

  throw new GameError("one_call_pending", "A One call is still being resolved.");
}

function ensureNoPendingBatchPlay(state: GameStateInternal): void {
  if (state.pendingBatchPlay) {
    throw new GameError("batch_in_progress", "Wait for the current batch to finish.");
  }
  if (state.pendingFlip) {
    throw new GameError("flip_in_progress", "Wait for the current Flip transition to finish.");
  }
  if (state.pendingDraw) {
    throw new GameError("draw_in_progress", "Wait for the current draw reveal to finish.");
  }
}

function effectBlocksActions(state: GameStateInternal): boolean {
  return isEffectBlocking(state);
}

function ensureNoBlockingEffect(state: GameStateInternal): void {
  if (state.pendingHandSwap) {
    throw new GameError("hand_swap_pending", "Wait for the hands to finish moving.");
  }
  if (effectBlocksActions(state)) {
    throw new GameError("chaos_pending", "Wait for the Chaos card to resolve.");
  }
}

function cardLabel(card: Card): string {
  const color = card.color ? `${card.color} ` : "";
  return `${color}${card.value}`;
}

function batchValueLabel(card: Card): string {
  return String(card.value);
}

type PresentationEventSeed = Omit<PresentationEvent, "id" | "seq" | "startsAt" | "resolvesAt"> & {
  startsAt?: number;
  resolvesAt?: number;
};

const LOG_PRESENTATION_KIND: Partial<Record<GameLogEntry["type"], PresentationEventKind>> = {
  play: "cardPlayed",
  batch: "batch",
  skip: "skip",
  reverse: "reverse",
  wild: "wild",
  challenge: "challenge",
  one: "one",
};

function presentationDuration(kind: PresentationEventKind): number {
  switch (kind) {
    case "penalty":
    case "stack":
    case "deflect":
    case "roundEnd":
    case "chaosBust":
      return 2_000;
    case "skip":
    case "reverse":
    case "wild":
    case "challenge":
    case "one":
    case "catch":
    case "flip":
      return 1_600;
    case "shuffle":
      return SHUFFLE_DURATION_MS;
    default:
      return 900;
  }
}

function sameValueDiscardRun(state: GameStateInternal, value: Card["value"]): number {
  let run = 0;
  const pile = state.discardPile;
  const stop = Math.max(0, pile.length - 8);
  for (let index = pile.length - 1; index >= stop; index -= 1) {
    if (pile[index]?.value !== value) break;
    run += 1;
  }
  return run > 1 ? run : 1;
}

function emitPresentation(state: GameStateInternal, seed: PresentationEventSeed): void {
  state.presentationEventSeq += 1;
  const startsAt = seed.startsAt ?? Date.now();
  state.presentationEvents.push({
    ...seed,
    id: state.presentationEventSeq,
    seq: state.presentationEventSeq,
    startsAt,
    resolvesAt: seed.resolvesAt ?? startsAt + presentationDuration(seed.kind)
  });

  if (state.presentationEvents.length > PRESENTATION_EVENT_HISTORY) {
    state.presentationEvents.splice(0, state.presentationEvents.length - PRESENTATION_EVENT_HISTORY);
  }
}

function pushLog(
  state: GameStateInternal,
  type: GameLogEntry["type"],
  message: string,
  presentation?: PresentationEventSeed | false
): void {
  state.seq += 1;
  state.actionLog.push({
    seq: state.seq,
    type,
    message,
    at: Date.now()
  });

  if (state.actionLog.length > 60) {
    state.actionLog.splice(0, state.actionLog.length - 60);
  }

  const fallbackKind = LOG_PRESENTATION_KIND[type];
  if (presentation !== false && (presentation || fallbackKind)) {
    emitPresentation(state, presentation ?? { kind: fallbackKind! });
  }
}
