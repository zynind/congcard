import { z } from "zod";
import {
  AVATARS,
  COLORS,
  DEFAULT_ROOM_SETTINGS,
  EMOTE_IDS,
  MODE_IDS,
  ROOM_CODE_PATTERN,
  TEAM_PLAYER_COUNT,
  normalizeChaosModeOptions,
  normalizeChatText,
  normalizeRoomCode,
  supportsTeams,
  type RoomSettings,
  type RoomSettingsInput
} from "@congcard/shared/protocol";

export const roomSettingsSchema = z.object({
  modeId: z.enum(MODE_IDS).default("standard"),
  maxPlayers: z.number().int().min(2).max(10).default(10),
  turnTimeoutSec: z.number().int().min(15).max(60).default(30),
  scoreTarget: z.union([z.literal(0), z.literal(500), z.literal("lastStand")]).default(0),
  allowMidGameJoin: z.boolean().default(true),
  jumpInEnabled: z.boolean().default(false),
  stackingEnabled: z.boolean().default(false),
  deflectEnabled: z.boolean().default(false),
  teamsEnabled: z.boolean().default(false),
  challengeEnabled: z.boolean().default(true),
  callEnabled: z.boolean().default(true),
  batchEnabled: z.boolean().default(false),
  keyboardShortcutsEnabled: z.boolean().default(true),
  absentPlayerAction: z.enum(["none", "draw", "autoplay"]).default("draw"),
  autoPlayCallOne: z.boolean().default(false),
  deckBoxes: z.number().int().min(1).max(6).default(1),
  modeOptions: z.record(z.string(), z.unknown()).default({})
});

export const roomSettingsUpdateSchema = z.object({
  modeId: z.enum(MODE_IDS).optional(),
  maxPlayers: z.number().int().min(2).max(10).optional(),
  turnTimeoutSec: z.number().int().min(15).max(60).optional(),
  scoreTarget: z.union([z.literal(0), z.literal(500), z.literal("lastStand")]).optional(),
  allowMidGameJoin: z.boolean().optional(),
  jumpInEnabled: z.boolean().optional(),
  stackingEnabled: z.boolean().optional(),
  deflectEnabled: z.boolean().optional(),
  teamsEnabled: z.boolean().optional(),
  challengeEnabled: z.boolean().optional(),
  callEnabled: z.boolean().optional(),
  batchEnabled: z.boolean().optional(),
  keyboardShortcutsEnabled: z.boolean().optional(),
  absentPlayerAction: z.enum(["none", "draw", "autoplay"]).optional(),
  autoPlayCallOne: z.boolean().optional(),
  deckBoxes: z.number().int().min(1).max(6).optional(),
  modeOptions: z.record(z.string(), z.unknown()).optional()
});

export const roomCodeSchema = z.string().transform(normalizeRoomCode).pipe(z.string().regex(ROOM_CODE_PATTERN));

export const joinOptionsSchema = z.object({
  nickname: z.string().trim().min(1).max(20),
  avatarId: z.enum(AVATARS),
  reconnectToken: z.string().max(512).optional(),
  resumeToken: z.string().max(256).optional(),
  supportsDelta: z.boolean().optional()
});

export const updateProfileSchema = z.object({
  nickname: z.string().trim().min(1).max(20),
  avatarId: z.enum(AVATARS).optional()
});

export const playCardSchema = z.object({
  cardId: z.string().min(1),
  declaredColor: z.enum(COLORS).optional()
});

export const playBatchSchema = z.object({
  cardIds: z.array(z.string().min(1)).min(2).max(60).refine((ids) => new Set(ids).size === ids.length, {
    message: "Card ids must be unique."
  }),
  declaredColor: z.enum(COLORS).optional()
});

export const chooseChaosTargetSchema = z.object({
  targetId: z.string().min(1)
});

export const chooseChaosCardSchema = z.object({
  cardId: z.string().min(1)
});

export const chooseSwapTargetSchema = z.object({
  targetId: z.string().min(1)
});

export const setTeamSchema = z.object({
  team: z.union([z.literal(0), z.literal(1)])
});

export const dealCardSchema = z.object({
  targetPlayerId: z.string().min(1)
});

export const playDrawnSchema = z.object({
  play: z.boolean(),
  declaredColor: z.enum(COLORS).optional()
});

export const chooseColorDrawSchema = z.object({
  mode: z.enum(["manual", "auto"])
});

export const catchOneSchema = z.object({
  targetId: z.string().min(1)
});

export const challengeSchema = z.object({
  accept: z.boolean()
});

export const setAwaySchema = z.object({
  away: z.boolean()
});

export const kickSchema = z.object({
  playerId: z.string().min(1)
});

export const emoteSchema = z.object({
  emoteId: z.enum(EMOTE_IDS)
});

export const chatSchema = z.object({
  // The raw cap only bounds the work; normalizeChatText applies the real limit.
  text: z.string().max(1_000).transform((raw, ctx) => {
    const text = normalizeChatText(raw);
    if (text === null) {
      ctx.addIssue({ code: "custom", message: "Chat text is empty or too long." });
      return z.NEVER;
    }
    return text;
  })
});

export const createRoomRequestSchema = z.object({
  settings: roomSettingsUpdateSchema.optional()
});

export function mergeRoomSettings(input?: RoomSettingsInput): RoomSettings {
  const parsed = roomSettingsUpdateSchema.parse(input ?? {});
  const scoreTarget = parsed.scoreTarget ?? DEFAULT_ROOM_SETTINGS.scoreTarget;
  const modeId = parsed.modeId ?? DEFAULT_ROOM_SETTINGS.modeId;
  const defaultCallEnabled = scoreTarget === "lastStand" || modeId === "chaos" ? false : DEFAULT_ROOM_SETTINGS.callEnabled;
  const defaultDeckBoxes = modeId === "chaos" ? 2 : DEFAULT_ROOM_SETTINGS.deckBoxes;
  const teamsEnabled = Boolean(parsed.teamsEnabled) && supportsTeams(modeId, scoreTarget);

  return {
    modeId,
    maxPlayers: teamsEnabled ? TEAM_PLAYER_COUNT : parsed.maxPlayers ?? DEFAULT_ROOM_SETTINGS.maxPlayers,
    turnTimeoutSec: parsed.turnTimeoutSec ?? DEFAULT_ROOM_SETTINGS.turnTimeoutSec,
    scoreTarget,
    allowMidGameJoin: parsed.allowMidGameJoin ?? DEFAULT_ROOM_SETTINGS.allowMidGameJoin,
    jumpInEnabled: parsed.jumpInEnabled ?? DEFAULT_ROOM_SETTINGS.jumpInEnabled,
    stackingEnabled: parsed.stackingEnabled ?? DEFAULT_ROOM_SETTINGS.stackingEnabled,
    deflectEnabled: parsed.deflectEnabled ?? DEFAULT_ROOM_SETTINGS.deflectEnabled,
    teamsEnabled,
    challengeEnabled: parsed.challengeEnabled ?? DEFAULT_ROOM_SETTINGS.challengeEnabled,
    callEnabled: parsed.callEnabled ?? defaultCallEnabled,
    batchEnabled: parsed.batchEnabled ?? DEFAULT_ROOM_SETTINGS.batchEnabled,
    keyboardShortcutsEnabled: parsed.keyboardShortcutsEnabled ?? DEFAULT_ROOM_SETTINGS.keyboardShortcutsEnabled,
    absentPlayerAction: parsed.absentPlayerAction ?? DEFAULT_ROOM_SETTINGS.absentPlayerAction,
    autoPlayCallOne: parsed.autoPlayCallOne ?? DEFAULT_ROOM_SETTINGS.autoPlayCallOne,
    deckBoxes: parsed.deckBoxes ?? defaultDeckBoxes,
    modeOptions: modeId === "chaos"
      ? normalizeChaosModeOptions(parsed.modeOptions)
      : parsed.modeOptions ?? DEFAULT_ROOM_SETTINGS.modeOptions
  };
}
