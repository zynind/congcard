import { createServer, type AddressInfo } from "node:net";
import { Server } from "@colyseus/core";
import { ColyseusTestServer } from "@colyseus/testing";
import { WebSocketTransport } from "@colyseus/ws-transport";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CHAT_COOLDOWN_MS, EMOTE_COOLDOWN_MS, EMOTE_IDS, normalizeChatText, type ChatMessage, type EmoteMessage, type GameSnapshot, type RoomSettingsInput } from "@congcard/shared";
import type { GameStateInternal } from "../src/engine/game.js";
import { GameRoom } from "../src/rooms/GameRoom.js";

interface TestClient {
  id: string;
  emotes: EmoteMessage[];
  chats: ChatMessage[];
  errors: string[];
  states: GameSnapshot[];
  send: (type: string, payload?: unknown) => void;
  leave: () => Promise<unknown>;
}

let colyseus: ColyseusTestServer;
let clockOffset = 0;
const realNow = Date.now.bind(Date);

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as AddressInfo;
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function openRoom(settings: RoomSettingsInput = {}): Promise<{ room: GameRoom; game: GameStateInternal }> {
  const room = await colyseus.createRoom<GameRoom>("game", { code: "EMOTES", settings });
  return { room, game: (room as unknown as { game: GameStateInternal }).game };
}

async function join(room: GameRoom, nickname: string): Promise<TestClient> {
  const connection = await colyseus.connectTo(room, { nickname, avatarId: "sun" });
  const client: TestClient = {
    id: connection.sessionId,
    emotes: [],
    chats: [],
    errors: [],
    states: [],
    send: (type, payload) => connection.send(type, payload),
    leave: () => connection.leave()
  };
  connection.onMessage("chat.emote", (message: EmoteMessage) => client.emotes.push(message));
  connection.onMessage("chat.message", (message: ChatMessage) => client.chats.push(message));
  connection.onMessage("error", (message: { code: string }) => client.errors.push(message.code));
  connection.onMessage("state", (snapshot: GameSnapshot) => client.states.push(snapshot));
  return client;
}

/** The server handles messages in order, so a later answered message proves the earlier ones were handled. */
async function settled(...clients: TestClient[]): Promise<void> {
  for (const client of clients) {
    const seen = client.states.length;
    client.send("room.resync");
    await vi.waitFor(() => expect(client.states.length).toBeGreaterThan(seen));
  }
}

describe("room messages", () => {
  beforeAll(async () => {
    vi.spyOn(Date, "now").mockImplementation(() => realNow() + clockOffset);
    const server = new Server({ transport: new WebSocketTransport(), greet: false, gracefullyShutdown: false });
    server.define("game", GameRoom);
    await server.listen(await freePort());
    colyseus = new ColyseusTestServer(server);
  });

  afterEach(async () => {
    await colyseus.cleanup();
  });

  afterAll(async () => {
    await colyseus.shutdown();
    vi.restoreAllMocks();
  });

  it("broadcasts an emote to everyone without touching the game", async () => {
    const { room, game } = await openRoom();
    const ava = await join(room, "Ava");
    const ben = await join(room, "Ben");
    game.phase = "playing";
    const wes = await join(room, "Wes");
    game.phase = "lobby";
    await settled(ava, ben, wes);
    const before = JSON.stringify({ seq: game.seq, log: game.actionLog, events: game.presentationEvents, players: game.players });
    const statesBefore = [ava, ben, wes].map((client) => client.states.length);

    ava.send("chat.emote", { emoteId: "nice" });

    const expected = [{ playerId: ava.id, emoteId: "nice" }];
    await vi.waitFor(() => {
      expect([ava.emotes, ben.emotes, wes.emotes]).toEqual([expected, expected, expected]);
    });
    expect(JSON.stringify({ seq: game.seq, log: game.actionLog, events: game.presentationEvents, players: game.players })).toBe(before);
    expect([ava, ben, wes].map((client) => client.states.length)).toEqual(statesBefore);
  });

  it("accepts every known emote and rejects unknown ones", async () => {
    const { room } = await openRoom();
    const ava = await join(room, "Ava");
    for (const emoteId of EMOTE_IDS) {
      ava.send("chat.emote", { emoteId });
      await settled(ava);
      clockOffset += EMOTE_COOLDOWN_MS;
    }
    expect(ava.emotes.map((emote) => emote.emoteId)).toEqual([...EMOTE_IDS]);

    ava.send("chat.emote", { emoteId: "<b>hi</b>" });
    await vi.waitFor(() => expect(ava.errors).toEqual(["invalid_action"]));
    expect(ava.emotes).toHaveLength(EMOTE_IDS.length);
  });

  it("drops extra emotes silently until the cooldown is over, per player", async () => {
    const { room } = await openRoom();
    const ava = await join(room, "Ava");
    const ben = await join(room, "Ben");

    ava.send("chat.emote", { emoteId: "hello" });
    ava.send("chat.emote", { emoteId: "gg" });
    await settled(ava);
    ben.send("chat.emote", { emoteId: "oops" });
    await settled(ben, ava);
    expect(ava.emotes).toEqual([
      { playerId: ava.id, emoteId: "hello" },
      { playerId: ben.id, emoteId: "oops" }
    ]);

    clockOffset += EMOTE_COOLDOWN_MS;
    ava.send("chat.emote", { emoteId: "close" });
    await settled(ava);
    expect(ava.emotes.at(-1)).toEqual({ playerId: ava.id, emoteId: "close" });
    expect(ava.emotes).toHaveLength(3);
    expect([...ava.errors, ...ben.errors]).toEqual([]);
  });

  it("refuses emotes from away players and from viewers", async () => {
    const { room, game } = await openRoom();
    const ava = await join(room, "Ava");
    const ben = await join(room, "Ben");
    game.phase = "playing";
    const wes = await join(room, "Wes");
    game.phase = "lobby";
    ben.send("room.setAway", { away: true });
    ben.send("chat.emote", { emoteId: "hello" });
    wes.send("chat.emote", { emoteId: "hello" });
    await vi.waitFor(() => {
      expect(ben.errors).toEqual(["player_away"]);
      expect(wes.errors).toEqual(["player_not_found"]);
    });
    await settled(ava);
    expect(ava.emotes).toEqual([]);
  });

  it("opens chat only after a round, for seated players, within the limits", async () => {
    const { room, game } = await openRoom();
    const ava = await join(room, "Ava");
    const ben = await join(room, "Ben");
    ava.send("chat.send", { text: "too early" });
    await vi.waitFor(() => expect(ava.errors).toEqual(["chat_closed"]));

    game.phase = "roundEnd";
    const wes = await join(room, "Wes");
    ava.send("chat.send", { text: "  gg   semua <b>!</b> " });
    const expected = [{ id: 1, playerId: ava.id, nickname: "Ava", text: "gg semua <b>!</b>" }];
    await vi.waitFor(() => expect([ava.chats, ben.chats, wes.chats]).toEqual([expected, expected, expected]));

    ava.send("chat.send", { text: "again" });
    await vi.waitFor(() => expect(ava.errors.at(-1)).toBe("rate_limited"));
    clockOffset += CHAT_COOLDOWN_MS;
    for (const text of ["x".repeat(101), "   ", "\u200b\u202e", 7]) ava.send("chat.send", { text });
    wes.send("chat.send", { text: "hi" });
    await vi.waitFor(() => expect(wes.errors).toEqual(["player_not_found"]));
    ava.send("chat.send", { text: "x".repeat(100) });
    await vi.waitFor(() => expect(ben.chats).toHaveLength(2));
  });

  it("cleans chat text without breaking names, accents or emoji", () => {
    expect(normalizeChatText("a\u202eb\nc")).toBe("ab c");
    expect(normalizeChatText("e" + "\u0301".repeat(30))!.length).toBeLessThan(5);
    expect(normalizeChatText("👨‍👩‍👧 mantap é")).toBe("👨‍👩‍👧 mantap é");
    expect(normalizeChatText("😀".repeat(100))).not.toBeNull();
    expect(normalizeChatText("😀".repeat(101))).toBeNull();
  });

  it("routes room.setTeam to the engine", async () => {
    const { room, game } = await openRoom({ teamsEnabled: true });
    const ava = await join(room, "Ava");
    const ben = await join(room, "Ben");
    expect(game.players.map((player) => player.team)).toEqual([0, 1]);

    ben.send("room.setTeam", { team: 0 });
    await vi.waitFor(() => expect(ava.states.at(-1)?.players.map((player) => player.team)).toEqual([0, 0]));
    ben.send("room.setTeam", { team: 2 });
    await vi.waitFor(() => expect(ben.errors).toEqual(["invalid_action"]));
    expect(game.players.map((player) => player.team)).toEqual([0, 0]);
  });

  it("routes game.chooseSwapTarget and moves the hands without a further message", async () => {
    const { room, game } = await openRoom({ modeId: "zeroSeven" });
    const clients = [await join(room, "Ava"), await join(room, "Ben"), await join(room, "Cy")];
    const [ava, ben, cy] = clients as [TestClient, TestClient, TestClient];
    game.players.forEach((player, index) => {
      player.hand = [1, 2, 3].slice(0, index + 1).map((value) => ({
        id: `${player.nickname}-${value}`,
        color: "green" as const,
        value: value as 1 | 2 | 3,
        deckIndex: 0
      }));
    });
    game.players[0]!.hand.push({ id: "seven", color: "red", value: 7, deckIndex: 0 }, { id: "keep", color: "blue", value: 9, deckIndex: 0 });
    game.discardPile = [{ id: "top", color: "red", value: 5, deckIndex: 0 }];
    game.activeColor = "red";
    game.phase = "playing";

    ava.send("game.playCard", { cardId: "seven" });
    await vi.waitFor(() => expect(cy.states.at(-1)?.pendingHandSwap?.phase).toBe("chooseTarget"));
    ben.send("game.chooseSwapTarget", { targetId: cy.id });
    await vi.waitFor(() => expect(ben.errors).toEqual(["not_hand_swap_chooser"]));
    ava.send("game.chooseSwapTarget", { targetId: cy.id });
    await vi.waitFor(() => expect(ava.states.at(-1)?.pendingHandSwap?.phase).toBe("moving"));

    await vi.waitFor(() => expect(ava.states.at(-1)?.pendingHandSwap).toBeUndefined(), { timeout: 4_000 });
    expect(ava.states.at(-1)?.self?.hand.map((card) => card.id)).toEqual(["Cy-1", "Cy-2", "Cy-3"]);
    expect(cy.states.at(-1)?.self?.hand.map((card) => card.id)).toEqual(["Ava-1", "keep"]);
    expect(ava.states.at(-1)?.currentPlayerId).toBe(ben.id);
  });
});
