import { describe, expect, it } from "vitest";
import type { Card, Color, GameSnapshot, ModeId, RoomSettings } from "@congcard/shared/protocol";
import { applySnapshotDelta, COLORS, DARK_COLORS, LIGHT_COLORS } from "@congcard/shared/protocol";
import { canPlayCard, canPlayOwnedCard } from "../src/lib/rules";
import { groupHand } from "../src/lib/handGroups";
import { batchCardGroups } from "../src/lib/batch";
import { translateLog, type Translate } from "../src/lib/log";
import enMessages from "../messages/en.json";
import idMessages from "../messages/id.json";

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function makeSettings(overrides: Partial<RoomSettings> = {}): RoomSettings {
  return {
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
    batchEnabled: true,
    keyboardShortcutsEnabled: true,
    absentPlayerAction: "draw",
    autoPlayCallOne: false,
    deckBoxes: 2,
    modeOptions: {},
    ...overrides
  };
}

function strictLookup(messages: unknown): Translate {
  return (key, values) => {
    const val = key.split(".").reduce<unknown>((node, part) => {
      if (node && typeof node === "object" && part in node) {
        return (node as Record<string, unknown>)[part];
      }
      return undefined;
    }, messages);
    if (typeof val !== "string") {
      throw new Error(`Missing i18n key: ${key}`);
    }
    return `${key}:${JSON.stringify(values ?? {})}`;
  };
}

describe("monorepo cross-module invariants and regressions", () => {
  it("preserves exact partition, playability parity, and deterministic sort invariants in groupHand and batchCardGroups across 100 randomized hands", () => {
    const rng = mulberry32(424242);
    const modes: ModeId[] = ["standard", "zeroSeven", "flip", "chaos"];
    const values: Card["value"][] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, "skip", "reverse", "draw2", "wild", "wild4", "flashbang", "nuke", "throwup"];

    for (let trial = 0; trial < 100; trial += 1) {
      const modeId = modes[trial % modes.length]!;
      const palette = modeId === "flip" && trial % 2 === 1 ? DARK_COLORS : LIGHT_COLORS;
      const handLen = 1 + Math.floor(rng() * 40);
      const hand: Card[] = [];
      for (let i = 0; i < handLen; i += 1) {
        const value = values[Math.floor(rng() * values.length)]!;
        const color: Color | null =
          value === "wild" || value === "wild4" || value === "flashbang" || value === "nuke"
            ? null
            : palette[Math.floor(rng() * palette.length)]!;
        hand.push({ id: `c-${trial}-${i}`, color, value, deckIndex: i % 2 });
      }

      const drawnCardId = rng() < 0.2 ? hand[Math.floor(rng() * hand.length)]!.id : undefined;
      const snap: GameSnapshot = {
        seq: trial + 1,
        code: "PARITY",
        phase: "playing",
        settings: makeSettings({
          modeId,
          stackingEnabled: rng() < 0.5,
          deflectEnabled: rng() < 0.5,
          jumpInEnabled: rng() < 0.5,
          batchEnabled: true
        }),
        players: [
          { id: "p0", nickname: "A", avatarId: "sun", seat: 0, cardCount: hand.length, score: 0, connected: true, away: false, isHost: true, ready: false, calledOne: false, autoPlay: false, missedDisconnectedTurns: 0, ping: 0 },
          { id: "p1", nickname: "B", avatarId: "moon", seat: 1, cardCount: 5, score: 0, connected: true, away: false, isHost: false, ready: false, calledOne: false, autoPlay: false, missedDisconnectedTurns: 0, ping: 0 }
        ],
        viewers: [],
        self: { id: "p0", role: "player", hand, ...(drawnCardId ? { drawnCardId } : {}) },
        discardTop: { id: "top", color: palette[0]!, value: (trial % 9) as Card["value"], deckIndex: 0 },
        activeColor: palette[trial % palette.length]!,
        direction: 1,
        currentPlayerId: rng() < 0.8 ? "p0" : "p1",
        roundNumber: 1,
        drawPileCount: 30,
        actionLog: []
      };

      // 1) canPlayCard === canPlayOwnedCard for every card in hand
      for (const card of hand) {
        expect(canPlayOwnedCard(snap, card)).toBe(canPlayCard(snap, card));
      }

      // 2) groupHand exact partition & ordering invariant
      const groups = groupHand(snap, false);
      const flattened = groups.flatMap((g) => g.cards);
      expect(flattened).toHaveLength(hand.length);
      expect(new Set(flattened.map((item) => item.card.id)).size).toBe(hand.length);

      for (const g of groups) {
        expect(g.count).toBe(g.cards.length);
        expect(g.playableCount).toBe(g.cards.filter((c) => c.playable).length);
        expect(g.drawnCount).toBe(g.cards.filter((c) => c.drawn).length);
        let seenUnplayable = false;
        for (const item of g.cards) {
          expect(item.playable).toBe(canPlayCard(snap, item.card));
          if (!item.playable) seenUnplayable = true;
          else expect(seenUnplayable).toBe(false);
        }
      }

      // 3) batchCardGroups invariants: every starter is playable, every group has >=2 cards of same batchable value
      const batches = batchCardGroups(snap, false);
      for (const bg of batches) {
        expect(bg.cards.length).toBeGreaterThanOrEqual(2);
        expect(bg.playableStarterIds.size).toBeGreaterThanOrEqual(1);
        for (const card of bg.cards) {
          expect(card.value).toBe(bg.value);
        }
        for (const starterId of bg.playableStarterIds) {
          const starter = hand.find((c) => c.id === starterId)!;
          expect(canPlayCard(snap, starter)).toBe(true);
        }
      }
    }
  });

  it("translates every server log template variant (singular, plural, chaos, auto-play) cleanly in both locales", () => {
    const templates = [
      "Ana played red 0.",
      "Ana played orange flip.",
      "Ana played wildColor.",
      "Ana played a batch of 4 draw5 cards.",
      "Ana drew 1 cards.",
      "Ana drew 5 cards to find 1 pink card.",
      "Ana drew 9 cards to find 2 cyan cards.",
      "Ana drew 2 cards after Steal.",
      "Ana drew 8 stacked cards.",
      "Ana threw up 1 card.",
      "Ana threw up 6 cards.",
      "Ana took 1 Nuke countdown card.",
      "Ana took 12 Nuke countdown cards.",
      "Ana busted out with 26 cards.",
      "Ana chose Budi for steal.",
      "Ana chose Budi for favor.",
      "Ana received a card from Budi.",
      "Ana auto-played green 8 during Time Skip.",
      "Ana auto-drew during Time Skip.",
      "Ana's Time Skip returned the turn.",
      "Ana flipped the deck 1 time.",
      "Ana flipped the deck 3 times.",
      "Ana deflected 1 card to Budi.",
      "Ana deflected 6 cards to Budi.",
      "Ana auto-drew one card while away.",
      "Ana auto-drew one card while disconnected.",
      "Ana auto-passed while away.",
      "Ana auto-passed while disconnected.",
      "Ana passed because no cards were left.",
      "Ana is away.",
      "Ana returned to the table.",
      "Ana is on auto play until they reconnect.",
      "Ana joined as a waiting player.",
      "Ana joined as a spectator.",
      "Ana joined the next round.",
      "Ana is now known as Budi.",
      "Ana began dealing.",
      "Ana reshuffled the deck.",
      "Ana is now the dealer.",
      "3 players were skipped by the batch.",
      "Turn direction changed 2 times.",
      "Flashbang shuffled every active hand.",
      "Game paused until at least two active players return.",
      "Game resumed.",
      "The draw pile ran out of cards."
    ];

    const tEn = strictLookup(enMessages);
    const tId = strictLookup(idMessages);

    for (const msg of templates) {
      expect(translateLog(msg, tEn), `en: ${msg}`).toMatch(/^log\./);
      expect(translateLog(msg, tId), `id: ${msg}`).toMatch(/^log\./);
    }

    // All colors accepted in "Active color is <color>."
    for (const color of COLORS) {
      expect(translateLog(`Active color is ${color}.`, tEn)).toMatch(/^log\.activeColor:/);
      expect(translateLog(`Active color is ${color}.`, tId)).toMatch(/^log\.activeColor:/);
    }
  });

  it("handles applySnapshotDelta log and presentation ring-buffer overflow boundaries cleanly", () => {
    const base: GameSnapshot = {
      seq: 30,
      frameId: 10,
      serverNow: 1000,
      code: "RING01",
      phase: "playing",
      settings: makeSettings(),
      players: [],
      viewers: [],
      direction: 1,
      roundNumber: 1,
      drawPileCount: 10,
      actionLog: Array.from({ length: 30 }, (_, i) => ({ seq: i + 1, type: "play" as const, message: `m${i + 1}`, at: i })),
      presentationEvents: Array.from({ length: 32 }, (_, i) => ({
        id: i + 1,
        seq: i + 1,
        kind: "cardPlayed" as const,
        startsAt: i,
        resolvesAt: i + 100
      }))
    };

    const next = applySnapshotDelta(base, {
      baseFrameId: 10,
      frameId: 11,
      seq: 33,
      serverNow: 1100,
      actionLogAppend: [
        { seq: 31, type: "play", message: "m31", at: 31 },
        { seq: 32, type: "play", message: "m32", at: 32 },
        { seq: 33, type: "play", message: "m33", at: 33 }
      ],
      presentationEventsAppend: [
        { id: 33, seq: 33, kind: "skip", startsAt: 33, resolvesAt: 133 },
        { id: 34, seq: 34, kind: "reverse", startsAt: 34, resolvesAt: 134 }
      ]
    })!;

    expect(next.actionLog).toHaveLength(30);
    expect(next.actionLog[0]!.seq).toBe(4);
    expect(next.actionLog[29]!.seq).toBe(33);
    expect(next.presentationEvents).toHaveLength(32);
    expect(next.presentationEvents![0]!.seq).toBe(3);
    expect(next.presentationEvents![31]!.seq).toBe(34);
  });
});
