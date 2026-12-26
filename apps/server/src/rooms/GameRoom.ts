import { Client, Room } from "@colyseus/core";
import { CHAT_COOLDOWN_MS, EMOTE_COOLDOWN_MS, type ChatMessage, type EmoteMessage } from "@congcard/shared/protocol";
import {
  challengeSchema,
  chatSchema,
  chooseChaosCardSchema,
  chooseChaosTargetSchema,
  chooseColorDrawSchema,
  chooseSwapTargetSchema,
  catchOneSchema,
  dealCardSchema,
  emoteSchema,
  joinOptionsSchema,
  kickSchema,
  playBatchSchema,
  playCardSchema,
  playDrawnSchema,
  roomSettingsUpdateSchema,
  setAwaySchema,
  setTeamSchema
} from "@congcard/shared/schemas";
import { config } from "../config.js";
import {
  addBot,
  addPlayer,
  autoDealRound,
  beginManualDeal,
  buildPingOnlyBroadcast,
  callOne,
  captureBroadcastFrame,
  catchOne,
  chooseChaosCard,
  chooseChaosTarget,
  chooseColorDraw,
  chooseSwapTarget,
  createDeltaBroadcaster,
  createGame,
  drawCard,
  drawColorCard,
  dealRoundCard,
  ensureCanChat,
  ensureCanEmote,
  GameError,
  handOverHost,
  kickPlayer,
  nextWakeAt,
  playBatch,
  playCard,
  playDrawn,
  removePlayer,
  resolveChallenge,
  reshuffleRoundDeck,
  setPlayerConnected,
  setPlayerAway,
  setReady,
  setTeam,
  snapshotFor,
  startRound,
  tickGame,
  updateSettings,
  type BroadcastFrame,
  type GameStateInternal
} from "../engine/game.js";
import { unregisterRoom } from "./directory.js";
import {
  createFullSnapshotEncoder,
  encodeEmoteMessage,
  encodeStateDelta,
  type FullSnapshotEncoder
} from "./snapshotEncoder.js";

interface GameRoomOptions {
  code: string;
  settings?: unknown;
}

interface ClientRateBucket {
  count: number;
  resetAt: number;
}

const CLIENT_MESSAGE_WINDOW_MS = 10_000;
const CLIENT_MESSAGE_LIMIT = 80;
// Ping-only changes are cosmetic; flushing them at the tick rate kept the
// room chattering full snapshots even when idle, and that very chatter queued
// ahead of ping probes and inflated the next measurements.
const PING_FLUSH_INTERVAL_MS = 2_000;
const MIN_TICK_DELAY_MS = 10;
const EMPTY_ROOM_TTL_MS = 120_000;

export class GameRoom extends Room {
  maxClients = 40;
  private game!: GameStateInternal;
  private readonly clientRateBuckets = new Map<string, ClientRateBucket>();
  private readonly deltaClients = new Set<string>();
  private readonly clientSyncedFrame = new Map<string, number>();
  private readonly lastEmoteAt = new Map<string, number>();
  private readonly lastChatAt = new Map<string, number>();
  private chatSeq = 0;
  private frameSeq = 0;
  private prevFrame: BroadcastFrame | null = null;
  private nextTickHandle: { clear(): void } | null = null;
  private nextTickAt = Number.POSITIVE_INFINITY;
  private emptyRoomTimer: { clear(): void } | null = null;
  // Pings change constantly; coalesce them into the next scheduled flush
  // instead of fanning out a broadcast on every ping message.
  private pingDirty = false;
  private nextPingFlushAt = 0;

  onCreate(options: GameRoomOptions): void {
    const settings = roomSettingsUpdateSchema.parse(options.settings ?? {});
    this.game = createGame(options.code, settings);
    this.maxClients = Math.max(40, this.game.settings.maxPlayers + 20);
    this.setPrivate(true);
    this.emptyRoomTimer = this.clock.setTimeout(() => {
      if (this.clients.length === 0) {
        void this.disconnect();
      }
    }, EMPTY_ROOM_TTL_MS);

    this.onMessage("room.ready", (client, message) => this.safe(client, () => {
      setReady(this.game, client.sessionId, Boolean(message?.ready ?? true));
      this.broadcastState();
    }));

    this.onMessage("room.updateSettings", (client, message) => this.safe(client, () => {
      const settingsUpdate = roomSettingsUpdateSchema.parse(message ?? {});
      updateSettings(this.game, client.sessionId, settingsUpdate);
      this.maxClients = Math.max(40, this.game.settings.maxPlayers + 20);
      this.broadcastState();
    }));

    this.onMessage("room.setAway", (client, message) => this.safe(client, () => {
      const payload = setAwaySchema.parse(message ?? {});
      setPlayerAway(this.game, client.sessionId, payload.away);
      this.broadcastState();
    }));

    this.onMessage("room.setTeam", (client, message) => this.safe(client, () => {
      const payload = setTeamSchema.parse(message);
      setTeam(this.game, client.sessionId, payload.team);
      this.broadcastState();
    }));

    this.onMessage("room.addBot", (client) => this.safe(client, () => {
      addBot(this.game, client.sessionId);
      this.broadcastState();
    }));

    this.onMessage("room.kick", (client, message) => this.safe(client, () => {
      const payload = kickSchema.parse(message);
      kickPlayer(this.game, client.sessionId, payload.playerId);
      this.broadcastState();
    }));

    this.onMessage("room.resync", (client) => {
      if (!this.allowClientMessage(client)) {
        return;
      }
      const frame = this.prevFrame ?? captureBroadcastFrame(this.game, ++this.frameSeq);
      this.prevFrame = frame;
      const batch = createDeltaBroadcaster(null, frame);
      client.send("state", batch.fullSnapshotFor(client.sessionId));
      this.clientSyncedFrame.set(client.sessionId, frame.frameId);
    });

    this.onMessage("game.start", (client) => this.safe(client, () => {
      const player = this.game.players.find((item) => item.id === client.sessionId);
      if (!player?.isHost) {
        throw new GameError("not_host", "Only the host can start the game.");
      }

      startRound(this.game);
      this.broadcastState();
    }));

    this.onMessage("game.reshuffleDeck", (client) => this.safe(client, () => {
      reshuffleRoundDeck(this.game, client.sessionId);
      this.broadcastState();
    }));

    this.onMessage("game.beginDeal", (client) => this.safe(client, () => {
      beginManualDeal(this.game, client.sessionId);
      this.broadcastState();
    }));

    this.onMessage("game.dealCard", (client, message) => this.safe(client, () => {
      const payload = dealCardSchema.parse(message);
      dealRoundCard(this.game, client.sessionId, payload.targetPlayerId);
      this.broadcastState();
    }));

    this.onMessage("game.autoDeal", (client) => this.safe(client, () => {
      autoDealRound(this.game, client.sessionId);
      this.broadcastState();
    }));

    this.onMessage("game.playCard", (client, message) => this.safe(client, () => {
      const payload = playCardSchema.parse(message);
      playCard(this.game, client.sessionId, payload.cardId, payload.declaredColor);
      this.broadcastState();
    }));

    this.onMessage("game.playBatch", (client, message) => this.safe(client, () => {
      const payload = playBatchSchema.parse(message);
      playBatch(this.game, client.sessionId, payload.cardIds, payload.declaredColor);
      this.broadcastState();
    }));

    this.onMessage("game.chooseChaosTarget", (client, message) => this.safe(client, () => {
      const payload = chooseChaosTargetSchema.parse(message);
      chooseChaosTarget(this.game, client.sessionId, payload.targetId);
      this.broadcastState();
    }));

    this.onMessage("game.chooseChaosCard", (client, message) => this.safe(client, () => {
      const payload = chooseChaosCardSchema.parse(message);
      chooseChaosCard(this.game, client.sessionId, payload.cardId);
      this.broadcastState();
    }));

    this.onMessage("game.chooseSwapTarget", (client, message) => this.safe(client, () => {
      const payload = chooseSwapTargetSchema.parse(message);
      chooseSwapTarget(this.game, client.sessionId, payload.targetId);
      this.broadcastState();
    }));

    this.onMessage("game.drawCard", (client) => this.safe(client, () => {
      drawCard(this.game, client.sessionId);
      this.broadcastState();
    }));

    this.onMessage("game.chooseColorDraw", (client, message) => this.safe(client, () => {
      const payload = chooseColorDrawSchema.parse(message);
      chooseColorDraw(this.game, client.sessionId, payload.mode);
      this.broadcastState();
    }));

    this.onMessage("game.drawColorCard", (client) => this.safe(client, () => {
      drawColorCard(this.game, client.sessionId);
      this.broadcastState();
    }));

    this.onMessage("game.playDrawn", (client, message) => this.safe(client, () => {
      const payload = playDrawnSchema.parse(message);
      playDrawn(this.game, client.sessionId, payload.play, payload.declaredColor);
      this.broadcastState();
    }));

    this.onMessage("game.callOne", (client) => this.safe(client, () => {
      callOne(this.game, client.sessionId);
      this.broadcastState();
    }));

    this.onMessage("game.catchOne", (client, message) => this.safe(client, () => {
      const payload = catchOneSchema.parse(message);
      catchOne(this.game, client.sessionId, payload.targetId);
      this.broadcastState();
    }));

    this.onMessage("game.challenge", (client, message) => this.safe(client, () => {
      const payload = challengeSchema.parse(message);
      resolveChallenge(this.game, client.sessionId, payload.accept);
      this.broadcastState();
    }));

    this.onMessage("chat.emote", (client, message) => this.safe(client, () => {
      const payload = emoteSchema.parse(message);
      ensureCanEmote(this.game, client.sessionId);
      const now = Date.now();
      if (now - (this.lastEmoteAt.get(client.sessionId) ?? 0) < EMOTE_COOLDOWN_MS) {
        return;
      }
      this.lastEmoteAt.set(client.sessionId, now);
      const emote: EmoteMessage = { playerId: client.sessionId, emoteId: payload.emoteId };
      const bytes = encodeEmoteMessage(emote);
      for (const peer of this.clients) {
        peer.enqueueRaw(bytes);
      }
    }));

    this.onMessage("chat.send", (client, message) => this.safe(client, () => {
      const { text } = chatSchema.parse(message);
      const player = ensureCanChat(this.game, client.sessionId);
      const now = Date.now();
      if (now - (this.lastChatAt.get(client.sessionId) ?? 0) < CHAT_COOLDOWN_MS) {
        throw new GameError("rate_limited", "Too many messages. Slow down.");
      }
      this.lastChatAt.set(client.sessionId, now);
      this.chatSeq += 1;
      const chat: ChatMessage = { id: this.chatSeq, playerId: player.id, nickname: player.nickname, text };
      this.broadcast("chat.message", chat);
    }));

    this.onMessage("room.ping", (client, message) => {
      // Silently drop floods: an abusive client must not be able to amplify
      // pings into snapshot fan-out. Legitimate pings (~1/s) are well under cap.
      if (!this.allowClientMessage(client)) {
        return;
      }

      const ping = typeof message?.ping === "number" ? Math.round(Math.max(0, Math.min(message.ping, 60_000))) : 0;
      const player = this.game.players.find((p) => p.id === client.sessionId);
      if (!player) {
        return;
      }

      // Smooth toward the sample: a probe that queued behind a snapshot burst
      // reads hundreds of ms even on a healthy link, and the raw value feeds
      // every sync-lead calculation. A real latency shift still converges
      // within a few one-second probes.
      const smoothed = player.ping === 0 ? ping : Math.round(player.ping * 0.6 + ping * 0.4);
      if (player.ping !== smoothed) {
        player.ping = smoothed;
        const wasDirty = this.pingDirty;
        this.pingDirty = true;
        if (!wasDirty) {
          this.scheduleNextTick();
        }
      }
    });
  }

  onJoin(client: Client, options: unknown): void {
    const payload = joinOptionsSchema.parse(options);
    if (this.emptyRoomTimer) {
      this.emptyRoomTimer.clear();
      this.emptyRoomTimer = null;
    }
    if (payload.supportsDelta) {
      this.deltaClients.add(client.sessionId);
    }
    this.clientSyncedFrame.delete(client.sessionId);
    addPlayer(this.game, client.sessionId, payload.nickname, payload.avatarId, payload.resumeToken);
    this.broadcastState();
  }

  onDrop(client: Client): void {
    const participant =
      this.game.players.find((item) => item.id === client.sessionId) ??
      this.game.viewers.find((item) => item.id === client.sessionId);
    if (!participant) {
      return;
    }

    this.clientSyncedFrame.delete(client.sessionId);
    setPlayerConnected(this.game, client.sessionId, false);
    this.broadcastState();
    this.allowReconnection(client, config.reconnectGraceSec);
  }

  onReconnect(client: Client): void {
    this.clientSyncedFrame.delete(client.sessionId);
    setPlayerConnected(this.game, client.sessionId, true);
    this.broadcastState();
  }

  onLeave(client: Client): void {
    this.clientRateBuckets.delete(client.sessionId);
    this.lastEmoteAt.delete(client.sessionId);
    this.lastChatAt.delete(client.sessionId);
    this.deltaClients.delete(client.sessionId);
    this.clientSyncedFrame.delete(client.sessionId);
    if (this.game.viewers.some((item) => item.id === client.sessionId)) {
      removePlayer(this.game, client.sessionId);
      this.broadcastState();
      return;
    }

    const player = this.game.players.find((item) => item.id === client.sessionId);
    const wasConnected = Boolean(player?.connected);
    if (wasConnected) {
      setPlayerConnected(this.game, client.sessionId, false);
    }
    if (handOverHost(this.game, client.sessionId) || wasConnected) {
      this.broadcastState();
    }
  }

  onDispose(): void {
    if (this.nextTickHandle) {
      this.nextTickHandle.clear();
      this.nextTickHandle = null;
    }
    if (this.emptyRoomTimer) {
      this.emptyRoomTimer.clear();
      this.emptyRoomTimer = null;
    }
    unregisterRoom(this.roomId);
  }

  private onScheduledTick(): void {
    this.nextTickHandle = null;
    this.nextTickAt = Number.POSITIVE_INFINITY;
    const now = Date.now();
    try {
      const changed = tickGame(this.game, now);
      if (changed) {
        this.broadcastState();
        return;
      }
      if (this.pingDirty && now >= this.nextPingFlushAt) {
        this.broadcastPingOnly();
        return;
      }
    } catch {
      // Never take the room down; retry shortly so transient failures recover.
      this.scheduleTickAt(now + 100, now);
      return;
    }
    this.scheduleNextTick(now);
  }

  private broadcastPingOnly(): void {
    const prevFrame = this.prevFrame;
    if (!prevFrame || this.clients.length === 0) {
      this.broadcastState();
      return;
    }

    const fast = buildPingOnlyBroadcast(this.game, prevFrame, ++this.frameSeq);
    if (!fast) {
      this.broadcastState();
      return;
    }

    this.pingDirty = false;
    this.nextPingFlushAt = Date.now() + PING_FLUSH_INTERVAL_MS;
    const { frame: currentFrame, delta } = fast;
    let sharedBytes: Uint8Array | null = null;
    let fullEncoder: FullSnapshotEncoder | null = null;

    for (const client of this.clients) {
      const id = client.sessionId;
      if (this.deltaClients.has(id) && this.clientSyncedFrame.get(id) === prevFrame.frameId) {
        sharedBytes ??= encodeStateDelta(delta);
        client.enqueueRaw(sharedBytes);
      } else {
        fullEncoder ??= createFullSnapshotEncoder(currentFrame);
        client.enqueueRaw(fullEncoder.encodeFor(id));
      }
      this.clientSyncedFrame.set(id, currentFrame.frameId);
    }

    this.prevFrame = currentFrame;
    this.scheduleNextTick();
  }

  private scheduleNextTick(now = Date.now()): void {
    let wakeAt = nextWakeAt(this.game, now);
    if (this.pingDirty && this.clients.length > 0) {
      const pingAt = Math.max(now, this.nextPingFlushAt);
      wakeAt = wakeAt === null ? pingAt : Math.min(wakeAt, pingAt);
    }

    if (wakeAt === null) {
      if (this.nextTickHandle) {
        this.nextTickHandle.clear();
        this.nextTickHandle = null;
        this.nextTickAt = Number.POSITIVE_INFINITY;
      }
      return;
    }

    this.scheduleTickAt(wakeAt, now);
  }

  private scheduleTickAt(targetAt: number, now = Date.now()): void {
    if (this.nextTickHandle && this.nextTickAt <= targetAt) {
      return;
    }
    if (this.nextTickHandle) {
      this.nextTickHandle.clear();
    }
    const delayMs = Math.max(MIN_TICK_DELAY_MS, targetAt - now);
    this.nextTickAt = now + delayMs;
    this.nextTickHandle = this.clock.setTimeout(() => this.onScheduledTick(), delayMs);
  }

  private broadcastState(): void {
    // Any broadcast carries the latest pings, so clear the dirty flag.
    this.pingDirty = false;
    this.nextPingFlushAt = Date.now() + PING_FLUSH_INTERVAL_MS;
    if (this.clients.length === 0) {
      this.prevFrame = null;
      this.scheduleNextTick();
      return;
    }

    const prevFrame = this.prevFrame;
    const currentFrame = captureBroadcastFrame(this.game, ++this.frameSeq, prevFrame);
    const batch = createDeltaBroadcaster(prevFrame, currentFrame);

    // Pre-encode the shared delta frame ONCE for all spectators and unaffected
    // players so crowded rooms avoid redundant MsgPack encoding per socket.
    let sharedDeltaBytes: Uint8Array | null = null;
    let fullEncoder: FullSnapshotEncoder | null = null;
    for (const client of this.clients) {
      const id = client.sessionId;
      const canDelta =
        prevFrame !== null &&
        batch.sharedDelta !== null &&
        this.deltaClients.has(id) &&
        this.clientSyncedFrame.get(id) === prevFrame.frameId;

      if (canDelta) {
        if (batch.canUseSharedDelta(id)) {
          sharedDeltaBytes ??= encodeStateDelta(batch.sharedDelta!);
          client.enqueueRaw(sharedDeltaBytes);
        } else {
          client.enqueueRaw(encodeStateDelta(batch.deltaFor(id)!));
        }
      } else {
        fullEncoder ??= createFullSnapshotEncoder(currentFrame);
        client.enqueueRaw(fullEncoder.encodeFor(id));
      }
      this.clientSyncedFrame.set(id, currentFrame.frameId);
    }

    this.prevFrame = currentFrame;
    this.scheduleNextTick();
  }

  private safe(client: Client, handler: () => void): void {
    if (!this.allowClientMessage(client)) {
      client.send("error", {
        code: "rate_limited",
        message: "Too many actions. Slow down."
      });
      return;
    }

    try {
      handler();
    } catch (error) {
      const gameError = error instanceof GameError ? error : new GameError("invalid_action", "That action is not allowed.");
      client.send("error", {
        code: gameError.code,
        message: gameError.message
      });
      // Force full state on next broadcast after an error recovery snapshot.
      this.clientSyncedFrame.delete(client.sessionId);
      client.send("state", snapshotFor(this.game, client.sessionId));
    }
  }

  private allowClientMessage(client: Client): boolean {
    const now = Date.now();
    const bucket = this.clientRateBuckets.get(client.sessionId);

    if (!bucket || now >= bucket.resetAt) {
      this.clientRateBuckets.set(client.sessionId, { count: 1, resetAt: now + CLIENT_MESSAGE_WINDOW_MS });
      return true;
    }

    if (bucket.count >= CLIENT_MESSAGE_LIMIT) {
      return false;
    }

    bucket.count += 1;
    return true;
  }
}
