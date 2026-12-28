"use client";

import { useEffect, useRef, useState } from "react";
import type { Card, GameSnapshot, PendingDrawState, PresentationEvent, VisibleCardFace } from "@congcard/shared";
import { anchorRect, takeCardRect } from "@/lib/anchors";
import type { AnimationPreset } from "@/lib/animationPresets";
import { cardText } from "@/lib/rules";
import { playSound } from "@/lib/sound";
import { selectBoardSnapshot, useRoomStore } from "@/lib/store";
import { getActiveTable } from "@/lib/table3d/registry";
import type { TableFlight } from "@/lib/table3d/types";
import { useGraphicsPreset } from "./AnimationProvider";

interface FlightRoute {
  from: string;
  to: string;
  delay?: number;
  /** Cards in the penalty that is complete once this card lands. */
  impact?: number | undefined;
}

type CardFlight = FlightRoute & { kind: "card"; card: Card | VisibleCardFace; pitchLevel?: number; batchIndex?: number; batchTotal?: number; drawReveal?: boolean; drawIndex?: number; drawTotal?: number };
type BackFlight = FlightRoute & { kind: "back"; drawIndex?: number; drawTotal?: number; dealing?: boolean; drawReveal?: boolean; exchange?: HandExchange };
type Flight = CardFlight | BackFlight | (FlightRoute & { kind: "token" });

interface HandExchange {
  durationMs: number;
  /** Sideways bow to the left of the travel direction, so opposite streams pass each other. */
  lane: number;
  silent: boolean;
}

const MAX_DRAW_FLIGHTS = 12;
const DRAW_STAGGER_SEC = 0.22;
const MAX_SWAP_CARDS = 6;
const MAX_ROTATE_CARDS = 3;
const POOL_SIZE = 30;
const MAX_TRACKED_IDS = 128;

// Exact polynomial eases: cubic out, cubic in, quadratic out, quadratic in.
const CUBIC_OUT = "cubic-bezier(0.333333, 1, 0.666667, 1)";
const CUBIC_IN = "cubic-bezier(0.333333, 0, 0.666667, 0)";
const QUAD_OUT = "cubic-bezier(0.333333, 0.666667, 0.666667, 1)";
const QUAD_IN = "cubic-bezier(0.333333, 0, 0.666667, 0.333333)";

// Pooled DOM elements for flights to reduce GC pressure
const elPool: HTMLDivElement[] = [];

function trackBoundedId(set: Set<number>, id: number): void {
  set.add(id);
  if (set.size > MAX_TRACKED_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
}

export function resolvedChaosGainPlayerIds(
  events: PresentationEvent[],
  previousServerNow: number,
  currentServerNow: number
): string[] {
  const playerIds = new Set<string>();
  for (const event of events) {
    if (event.kind !== "chaos" || event.resolvesAt < previousServerNow - 250 || event.resolvesAt > currentServerNow + 500) {
      continue;
    }
    if (event.chaosKind === "flashbang") {
      event.targetIds?.forEach((playerId) => playerIds.add(playerId));
    } else if (event.chaosKind === "nuke" && event.targetIds?.[0]) {
      playerIds.add(event.targetIds[0]);
    }
  }
  return [...playerIds];
}

export function nukePenaltyFlightCount(event: PresentationEvent): number {
  return event.kind === "chaos" && event.chaosKind === "nuke" && event.phase === "detonating"
    ? Math.min(MAX_DRAW_FLIGHTS, event.amount ?? 0)
    : 0;
}

function handAnchor(playerId: string, snapshot: GameSnapshot): string {
  return playerId === snapshot.self?.id ? "hand" : `seat:${playerId}`;
}

/** Card backs for a hand swap or a rotation, spread over the time the server gives the move. */
export function exchangeFlights(event: PresentationEvent, snapshot: GameSnapshot, serverNow: number): BackFlight[] {
  const legs: Array<{ from: string; to: string; cards: number; lane: number }> = [];
  const cardsOf = (id: string) => snapshot.players.find((player) => player.id === id)?.cardCount ?? 0;

  if (event.kind === "handSwap" && event.actorId && event.targetIds?.[0]) {
    const pair = [event.actorId, event.targetIds[0]] as const;
    legs.push({ from: pair[0], to: pair[1], cards: Math.min(MAX_SWAP_CARDS, cardsOf(pair[0])), lane: 1 });
    legs.push({ from: pair[1], to: pair[0], cards: Math.min(MAX_SWAP_CARDS, cardsOf(pair[1])), lane: 1 });
  } else if (event.kind === "handRotate" && event.targetIds && event.targetIds.length > 1) {
    const ids = event.targetIds;
    ids.forEach((from, index) => {
      const to = ids[(index + snapshot.direction + ids.length) % ids.length]!;
      legs.push({ from, to, cards: Math.min(MAX_ROTATE_CARDS, cardsOf(from)), lane: snapshot.direction * 0.45 });
    });
  }

  const span = Math.max(0, event.resolvesAt - event.startsAt);
  const durationMs = Math.min(900, Math.max(280, span * 0.6));
  return legs.flatMap((leg, legIndex) => {
    const stagger = leg.cards > 1 ? Math.max(0, span - durationMs) / (leg.cards - 1) : 0;
    return Array.from({ length: leg.cards }, (_, index): BackFlight => ({
      kind: "back",
      from: handAnchor(leg.from, snapshot),
      to: handAnchor(leg.to, snapshot),
      delay: Math.max(0, event.startsAt + index * stagger - serverNow) / 1000,
      drawIndex: index + 1,
      exchange: { durationMs, lane: leg.lane * (0.8 + (index % 3) * 0.15), silent: legIndex > 0 }
    }));
  });
}

/** Hands that changed owner grow without drawing, so their gain must not fly from the draw pile. */
export function exchangeGainPlayerIds(previous: GameSnapshot, current: GameSnapshot): string[] {
  const playerIds = new Set<string>();
  for (const pending of [previous.pendingHandSwap, current.pendingHandSwap]) {
    if (pending?.phase !== "moving") continue;
    if (pending.kind === "rotate") {
      current.players.forEach((player) => playerIds.add(player.id));
    } else {
      playerIds.add(pending.actorId);
      if (pending.targetId) playerIds.add(pending.targetId);
    }
  }
  const since = (previous.serverNow ?? current.serverNow ?? 0) - 250;
  for (const event of current.presentationEvents ?? []) {
    if ((event.kind !== "handSwap" && event.kind !== "handRotate") || event.resolvesAt < since) continue;
    if (event.actorId) playerIds.add(event.actorId);
    event.targetIds?.forEach((playerId) => playerIds.add(playerId));
  }
  return [...playerIds];
}

/** Size of the penalty that ends with this drawn card, if it is one. */
function completedPenalty(pending: PendingDrawState | undefined): number | undefined {
  if (!pending?.reveal || !pending.totalCount || pending.totalCount < 2) return undefined;
  if (pending.reason !== "penalty" && pending.reason !== "challenge" && pending.reason !== "catch") return undefined;
  return pending.reveal.index >= pending.totalCount ? pending.totalCount : undefined;
}

function acquireEl(): HTMLDivElement {
  return elPool.pop() ?? document.createElement("div");
}

function releaseEl(el: HTMLDivElement) {
  el.replaceChildren();
  el.style.cssText = "";
  if (elPool.length < POOL_SIZE) {
    elPool.push(el);
  }
}

export function FlightLayer() {
  const layerRef = useRef<HTMLDivElement>(null);
  const prevRef = useRef<GameSnapshot | null>(null);
  const animatedBatchIds = useRef(new Set<number>());
  const animatedChaosIds = useRef(new Set<number>());
  const animatedDealIds = useRef(new Set<number>());
  const animatedDrawIds = useRef(new Set<number>());
  const animatedPresentationIds = useRef(new Set<number>());
  const scheduledTimers = useRef(new Set<number>());
  const [reducedMotion, setReducedMotion] = useState(false);
  const snapshot = useRoomStore(selectBoardSnapshot);
  const clockOffset = useRoomStore((state) => state.clockOffset);
  const { preset } = useGraphicsPreset();

  useEffect(() => {
    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReducedMotion(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  useEffect(() => {
    const prev = prevRef.current;
    prevRef.current = snapshot;

    const layer = layerRef.current;
    if (!snapshot || !layer) {
      return;
    }

    if (prev && prev.code !== snapshot.code) {
      animatedBatchIds.current.clear();
      animatedChaosIds.current.clear();
      animatedDealIds.current.clear();
      animatedDrawIds.current.clear();
      animatedPresentationIds.current.clear();
      for (const id of scheduledTimers.current) window.clearTimeout(id);
      scheduledTimers.current.clear();
    }

    if (reducedMotion || preset.reduceMotion) {
      for (const id of scheduledTimers.current) window.clearTimeout(id);
      scheduledTimers.current.clear();
      return;
    }

    const scheduleTimer = (fn: () => void, delayMs: number) => {
      const id = window.setTimeout(() => {
        scheduledTimers.current.delete(id);
        fn();
      }, delayMs);
      scheduledTimers.current.add(id);
    };

    const flights: Flight[] = [];
    const drawReveal = snapshot.pendingDraw?.reveal;
    if (drawReveal && !animatedDrawIds.current.has(drawReveal.id)) {
      trackBoundedId(animatedDrawIds.current, drawReveal.id);
      const serverNow = Date.now() + clockOffset;
      const destination = snapshot.pendingDraw?.playerId === snapshot.self?.id ? "hand" : `seat:${snapshot.pendingDraw?.playerId}`;
      const common = {
        from: "draw",
        to: destination,
        delay: Math.max(0, drawReveal.startsAt - serverNow) / 1000,
        drawIndex: drawReveal.index,
        drawTotal: snapshot.pendingDraw?.totalCount,
        drawReveal: true,
        impact: completedPenalty(snapshot.pendingDraw)
      };
      flights.push(drawReveal.visibleCard ? { kind: "card", card: drawReveal.visibleCard, ...common } : { kind: "back", ...common });
    }
    const dealEvent = snapshot.roundDeal?.event;
    if (dealEvent && !animatedDealIds.current.has(dealEvent.id)) {
      trackBoundedId(animatedDealIds.current, dealEvent.id);
      const serverNow = Date.now() + clockOffset;
      if (dealEvent.kind === "shuffle") {
        scheduleTimer(() => playSound("shuffle"), Math.max(0, dealEvent.startsAt - serverNow));
        scheduleTimer(() => playSound("shuffleSettle"), Math.max(0, dealEvent.resolvesAt - serverNow - 120));
      } else if (dealEvent.kind === "deal") {
        dealEvent.targetPlayerIds.forEach((targetPlayerId, index) => {
          flights.push({
            kind: "back",
            from: "draw",
            to: targetPlayerId === snapshot.self?.id ? "hand" : `seat:${targetPlayerId}`,
            delay: Math.max(0, dealEvent.startsAt + index * dealEvent.cardIntervalMs - serverNow) / 1000,
            drawIndex: index + 1,
            drawTotal: dealEvent.targetPlayerIds.length,
            dealing: true
          });
        });
      } else {
        const delay = Math.max(0, dealEvent.startsAt - serverNow) / 1000;
        flights.push({ kind: "card", card: dealEvent.card, from: "draw", to: "discard", delay });
        scheduleTimer(() => playSound("opening"), Math.max(0, dealEvent.startsAt - serverNow));
        scheduleTimer(() => playSound("dealComplete"), Math.max(0, dealEvent.resolvesAt - serverNow));
      }
    }
    if (!prev || prev.code !== snapshot.code) {
      spawnFlightsBatch(layer, flights, preset, scheduleTimer, snapshot.self?.id);
      return;
    }
    const sameRound =
      prev.roundNumber === snapshot.roundNumber && prev.phase === "playing" && snapshot.phase === "playing";

    if (sameRound) {
      const previousPresentationSeq = prev.presentationEvents?.at(-1)?.seq ?? 0;
      const resolvedBatchTop = prev.pendingBatchPlay?.cards.at(-1)?.id;
      if (
        snapshot.discardTop &&
        snapshot.discardTop.id !== prev.discardTop?.id &&
        snapshot.discardTop.id !== resolvedBatchTop
      ) {
        let playedActor: string | undefined;
        const events = snapshot.presentationEvents ?? [];
        for (let idx = events.length - 1; idx >= 0; idx -= 1) {
          const ev = events[idx]!;
          if (ev.seq <= previousPresentationSeq) break;
          if (ev.kind === "cardPlayed" && ev.actorId) {
            playedActor = ev.actorId;
            break;
          }
        }
        const fromId = playedActor ?? prev.currentPlayerId;
        if (fromId) {
          flights.push({
            kind: "card",
            card: snapshot.discardTop,
            from: fromId === snapshot.self?.id ? "hand" : `seat:${fromId}`,
            to: "discard"
          });
        }
      }

      const batch = snapshot.pendingBatchPlay;
      if (batch && !animatedBatchIds.current.has(batch.id)) {
        trackBoundedId(animatedBatchIds.current, batch.id);
        const source = batch.playerId === snapshot.self?.id ? "hand" : `seat:${batch.playerId}`;
        const serverNow = Date.now() + clockOffset;
        batch.cards.forEach((card, index) => {
          flights.push({
            kind: "card",
            card,
            from: source,
            to: "discard",
            delay: Math.max(0, batch.startsAt + index * batch.cardIntervalMs - serverNow) / 1000,
            pitchLevel: Math.min(8, index + 1),
            batchIndex: index + 1,
            batchTotal: batch.cards.length
          });
        });
      }

      const chaos = snapshot.pendingChaos;
      if (chaos?.kind === "throwup" && chaos.affectedCards?.length && !animatedChaosIds.current.has(chaos.id)) {
        trackBoundedId(animatedChaosIds.current, chaos.id);
        const source = chaos.actorId === snapshot.self?.id ? "hand" : `seat:${chaos.actorId}`;
        const serverNow = Date.now() + clockOffset;
        chaos.affectedCards.forEach((card, index) => {
          flights.push({
            kind: "card",
            card,
            from: source,
            to: "discard",
            delay: Math.max(0, chaos.startsAt + 1_100 + index * 90 - serverNow) / 1000,
            pitchLevel: Math.min(8, index + 1),
            batchIndex: index + 1,
            batchTotal: chaos.affectedCards?.length
          });
        });
      }

      const serverNow = Date.now() + clockOffset;
      const handledGainIds = new Set<string>();
      for (const event of snapshot.presentationEvents ?? []) {
        if (event.seq <= previousPresentationSeq || animatedPresentationIds.current.has(event.id)) {
          continue;
        }
        trackBoundedId(animatedPresentationIds.current, event.id);
        const transfer = chaosTransferFlight(event, snapshot);
        if (transfer) {
          if (event.actorId) handledGainIds.add(event.actorId);
          flights.push({
            ...transfer,
            delay: Math.max(0, event.startsAt - serverNow) / 1000
          });
        }
        flights.push(...exchangeFlights(event, snapshot, serverNow));
        if (event.kind === "chaos" && event.chaosKind === "nuke" && event.phase === "detonating" && event.targetIds?.[0]) {
          const targetId = event.targetIds[0];
          const destination = targetId === snapshot.self?.id ? "hand" : `seat:${targetId}`;
          handledGainIds.add(targetId);
          const penaltyCards = nukePenaltyFlightCount(event);
          for (let index = 0; index < penaltyCards; index += 1) {
            flights.push({
              kind: "back",
              from: "discard",
              to: destination,
              delay: Math.max(0, event.startsAt + 1_800 + index * 55 - serverNow) / 1000,
              drawIndex: index + 1,
              drawTotal: event.amount ?? 0,
              impact: index === penaltyCards - 1 ? event.amount : undefined
            });
          }
        }
      }

      const previousServerNow = prev.serverNow ?? serverNow;
      const currentServerNow = snapshot.serverNow ?? serverNow;
      resolvedChaosGainPlayerIds(snapshot.presentationEvents ?? [], previousServerNow, currentServerNow)
        .forEach((playerId) => handledGainIds.add(playerId));
      exchangeGainPlayerIds(prev, snapshot).forEach((playerId) => handledGainIds.add(playerId));

      for (const player of snapshot.players) {
        const before = prev.players.find((item) => item.id === player.id);
        if (!before) {
          continue;
        }

        const gained = player.cardCount - before.cardCount;
        if (gained > 0 && !snapshot.pendingDraw && !prev.pendingDraw && !handledGainIds.has(player.id)) {
          const to = player.id === snapshot.self?.id ? "hand" : `seat:${player.id}`;
          const visibleGained = Math.min(gained, MAX_DRAW_FLIGHTS);
          for (let i = 0; i < visibleGained; i += 1) {
            flights.push({
              kind: "back",
              from: "draw",
              to,
              delay: i * DRAW_STAGGER_SEC,
              drawIndex: i + 1,
              drawTotal: gained,
              impact: gained > 1 && i === visibleGained - 1 ? gained : undefined
            });
          }
        }
      }
    }

    if (
      snapshot.phase === "playing" &&
      prev.currentPlayerId &&
      snapshot.currentPlayerId &&
      snapshot.currentPlayerId !== prev.currentPlayerId
    ) {
      flights.push({ kind: "token", from: `seat:${prev.currentPlayerId}`, to: `seat:${snapshot.currentPlayerId}` });
    }

    spawnFlightsBatch(layer, flights, preset, scheduleTimer, snapshot.self?.id);
  }, [clockOffset, reducedMotion, snapshot, preset]);

  useEffect(() => {
    const layer = layerRef.current;
    const timers = scheduledTimers.current;
    return () => {
      for (const id of timers) {
        window.clearTimeout(id);
      }
      timers.clear();
      if (layer) {
        // Cancelling skips onfinish. A remounted layer must not retain any
        // untransformed cards at the viewport origin.
        for (const flight of layer.children) flight.getAnimations().forEach((animation) => animation.cancel());
        layer.replaceChildren();
      }
    };
  }, []);

  return (
    <>
      <div ref={layerRef} className="pointer-events-none fixed inset-0 z-[70] overflow-hidden" aria-hidden="true" />
      {reducedMotion && snapshot?.pendingBatchPlay ? (
        <div className="pointer-events-none fixed inset-x-0 top-1/2 z-[70] flex justify-center" aria-live="polite">
          <span className="display rounded-full border border-[var(--gold)]/60 bg-black/80 px-5 py-2 font-black text-[var(--gold-strong)]">
            Batch x{snapshot.pendingBatchPlay.cards.length}
          </span>
        </div>
      ) : null}
    </>
  );
}

function chaosTransferFlight(event: PresentationEvent, snapshot: GameSnapshot): Flight | null {
  if (
    event.kind !== "chaos" ||
    event.phase !== "sequence" ||
    (event.chaosKind !== "steal" && event.chaosKind !== "favor") ||
    !event.actorId ||
    !event.targetIds?.[0]
  ) {
    return null;
  }

  const actorDestination = event.actorId === snapshot.self?.id ? "hand" : `seat:${event.actorId}`;
  return {
    kind: "back",
    from: `seat:${event.targetIds[0]}`,
    to: actorDestination,
    drawIndex: 1,
    drawTotal: 1
  };
}

interface FlightTiming {
  firstLeg: number;
  secondLeg: number;
  fade: number;
}

type ScheduleTimer = (fn: () => void, delayMs: number) => void;

function flightTiming(flight: Flight, preset: AnimationPreset): FlightTiming {
  const isDrawReveal = flight.kind !== "token" && Boolean(flight.drawReveal);
  const isDealFlight = flight.kind === "back" && Boolean(flight.dealing);
  const scale = preset.durationScale;
  const timing = {
    firstLeg: (isDrawReveal ? 0.13 : isDealFlight ? 0.15 : flight.kind === "back" ? 0.42 : 0.3) * scale,
    secondLeg: (isDrawReveal ? 0.13 : isDealFlight ? 0.16 : flight.kind === "back" ? 0.38 : 0.3) * scale,
    fade: (isDrawReveal ? 0.05 : isDealFlight ? 0.05 : flight.kind === "back" ? 0.18 : 0.16) * scale
  };
  if (flight.kind === "back" && flight.exchange) {
    timing.firstLeg = flight.exchange.durationMs / 2000;
    timing.secondLeg = flight.exchange.durationMs / 2000;
  }
  return timing;
}

function scheduleFlightSounds(flight: Flight, timing: FlightTiming, scheduleTimer: ScheduleTimer) {
  if (flight.kind === "back") {
    if (flight.exchange?.silent) return;
    const pitchLevel = Math.min(8, Math.max(1, flight.drawIndex ?? 1));
    const sound = flight.dealing || flight.exchange ? "dealTick" : "drawTick";
    scheduleTimer(() => playSound(sound, pitchLevel), Math.max(0, (flight.delay ?? 0) * 1000));
  } else if (flight.kind === "card" && flight.pitchLevel) {
    const delayMs = Math.max(0, (flight.delay ?? 0) * 1000);
    scheduleTimer(() => playSound("matchChain", flight.pitchLevel), delayMs);
    if (flight.batchTotal && flight.batchIndex === flight.batchTotal) {
      const landMs = Math.max(0, ((flight.delay ?? 0) + timing.firstLeg + timing.secondLeg) * 1000);
      scheduleTimer(() => playSound("batchFinale", Math.min(8, flight.batchTotal!)), landMs);
    }
  } else if (flight.kind === "card" && flight.drawReveal) {
    scheduleTimer(
      () => playSound("drawTick", Math.min(8, Math.max(1, flight.drawIndex ?? 1))),
      Math.max(0, (flight.delay ?? 0) * 1000)
    );
  }
}

/** The same flight as the 3D table wants it; the player's own cards leave from and return to the hand. */
export function toTableFlight(flight: CardFlight | BackFlight, timing: FlightTiming, selfId?: string): TableFlight {
  const selfSeat = selfId ? `seat:${selfId}` : null;
  const from = flight.from === selfSeat ? "hand" : flight.from;
  const to = flight.to === selfSeat ? "hand" : flight.to;
  const common = {
    from,
    to,
    delayMs: Math.max(0, (flight.delay ?? 0) * 1000),
    durationMs: (timing.firstLeg + timing.secondLeg) * 1000,
    impact: flight.impact
  };
  if (flight.kind === "card") {
    return {
      ...common,
      face: flight.card,
      cardId: to === "discard" && "id" in flight.card ? flight.card.id : undefined,
      reveal: Boolean(flight.drawReveal) || from !== "hand",
      badge: flight.batchIndex ? String(flight.batchIndex) : undefined
    };
  }
  return {
    ...common,
    face: null,
    badge: !flight.dealing && flight.drawTotal && flight.drawTotal > 1 && flight.drawIndex ? `+${flight.drawIndex}` : undefined,
    lane: flight.exchange?.lane,
    trail: Boolean(flight.exchange)
  };
}

// Batches all anchorRect reads before DOM writes and reuses measured dimensions
// per flight kind to avoid O(N) read-write forced reflows on multi-card deals.
function spawnFlightsBatch(
  layer: HTMLDivElement,
  flights: Flight[],
  preset: AnimationPreset,
  scheduleTimer: ScheduleTimer,
  selfId?: string
): void {
  if (flights.length === 0) return;

  const activeTable = getActiveTable();
  const domFlights: Array<{ flight: Flight; timing: FlightTiming; fromRect: DOMRect; toRect: DOMRect }> = [];
  const rectCache = new Map<string, DOMRect | null>();

  for (let i = 0; i < flights.length; i += 1) {
    const flight = flights[i]!;
    const timing = flightTiming(flight, preset);
    if (flight.kind !== "token" && activeTable?.fly(toTableFlight(flight, timing, selfId))) {
      scheduleFlightSounds(flight, timing, scheduleTimer);
      continue;
    }
    const cardOrigin =
      flight.kind === "card" && flight.from === "hand" && "id" in flight.card ? takeCardRect(flight.card.id) : null;
    if (!cardOrigin && !rectCache.has(flight.from)) rectCache.set(flight.from, anchorRect(flight.from));
    if (!rectCache.has(flight.to)) rectCache.set(flight.to, anchorRect(flight.to));
    const fromRect = cardOrigin ?? rectCache.get(flight.from);
    const toRect = rectCache.get(flight.to);
    if (fromRect && toRect) {
      domFlights.push({ flight, timing, fromRect, toRect });
    }
  }
  if (domFlights.length === 0) return;

  const built: Array<{ el: HTMLDivElement; flight: Flight; timing: FlightTiming; from: DOMRect; to: DOMRect }> = [];
  const fragment = document.createDocumentFragment();
  for (let i = 0; i < domFlights.length; i += 1) {
    const { flight, timing, fromRect, toRect } = domFlights[i]!;
    const el = buildFlightElement(flight, scheduleTimer);
    fragment.appendChild(el);
    built.push({ el, flight, timing, from: fromRect, to: toRect });
  }
  layer.appendChild(fragment);

  let cardDims: { w: number; h: number } | null = null;
  let tokenDims: { w: number; h: number } | null = null;
  for (let i = 0; i < built.length; i += 1) {
    const item = built[i]!;
    const dims = item.flight.kind === "token"
      ? (tokenDims ??= { w: item.el.offsetWidth, h: item.el.offsetHeight })
      : (cardDims ??= { w: item.el.offsetWidth, h: item.el.offsetHeight });
    animateFlightElement(item.el, item.flight, item.timing, item.from, item.to, dims.w, dims.h, preset, scheduleTimer);
  }
}

function buildFlightElement(flight: Flight, scheduleTimer: ScheduleTimer): HTMLDivElement {
  const el = acquireEl();
  if (flight.kind === "card") {
    el.className = "flight-card-shell";
    const card = document.createElement("div");
    const faceClass = `card-face card-small ${flight.card.side ? `card-side-${flight.card.side}` : "card-side-light"} ${flight.card.color ? `card-${flight.card.color}` : "card-wild"}`;
    card.className = flight.drawReveal ? "card-face card-small card-back flight-reveal-flip" : faceClass;
    el.appendChild(card);
    const label = document.createElement("span");
    label.className = "flight-card-label";
    label.textContent = cardText(flight.card);
    if (flight.drawReveal) label.hidden = true;
    card.appendChild(label);
    if (flight.drawReveal) {
      scheduleTimer(() => {
        card.className = `${faceClass} flight-reveal-flip revealed`;
        label.hidden = false;
      }, Math.max(0, ((flight.delay ?? 0) * 1000) + 110));
    }
    if (flight.batchIndex) {
      const badge = document.createElement("span");
      badge.className = "flight-draw-badge";
      badge.textContent = String(flight.batchIndex);
      el.appendChild(badge);
      el.style.zIndex = String(flight.batchIndex);
    }
  } else if (flight.kind === "back") {
    el.className = "flight-card-shell";
    const card = document.createElement("div");
    card.className = "card-face card-small card-back";
    el.appendChild(card);
    if (!flight.dealing && flight.drawTotal && flight.drawTotal > 1 && flight.drawIndex) {
      const badge = document.createElement("span");
      badge.className = "flight-draw-badge";
      badge.textContent = `+${flight.drawIndex}`;
      el.appendChild(badge);
    }
  } else {
    el.className = "turn-token";
  }
  el.style.position = "absolute";
  el.style.left = "0";
  el.style.top = "0";
  el.style.willChange = "transform";
  return el;
}

function animateFlightElement(
  el: HTMLDivElement,
  flight: Flight,
  timing: FlightTiming,
  from: DOMRect,
  to: DOMRect,
  elWidth: number,
  elHeight: number,
  preset: AnimationPreset,
  scheduleTimer: ScheduleTimer
) {
  const startX = from.left + from.width / 2 - elWidth / 2;
  const startY = from.top + from.height / 2 - elHeight / 2;
  const endX = to.left + to.width / 2 - elWidth / 2;
  const endY = to.top + to.height / 2 - elHeight / 2;
  // Short deal targets sit directly below the heading. Keep the arc between
  // endpoints so even the first row receives its card without crossing the title.
  const compactDeal = flight.kind === "back" && flight.dealing && elWidth < 40;
  const lift = preset.flightArc ? Math.max(40, Math.abs(endY - startY) * 0.35) : 0;
  const apexY = compactDeal
    ? Math.max(Math.min(startY, endY), (startY + endY) / 2 - lift * 0.5)
    : Math.min(startY, endY) - lift;
  const isDrawReveal = flight.kind !== "token" && Boolean(flight.drawReveal);
  const spin = flight.kind === "token" || isDrawReveal ? 0 : startX < endX ? 14 : -14;
  const bow = flight.kind === "back" && flight.exchange ? sidewaysBow(startX, startY, endX, endY, flight.exchange.lane) : null;
  scheduleFlightSounds(flight, timing, scheduleTimer);

  const total = timing.firstLeg + timing.secondLeg + timing.fade;
  const start = { transform: pose(startX, startY, 0, flight.kind === "token" ? 0.6 : 0.72), opacity: 0.95 };
  const keyframes: Keyframe[] = preset.flightArc && lift > 0
    ? [
        { ...start, offset: 0, easing: CUBIC_OUT },
        {
          transform: pose(
            (startX + endX) / 2 + (bow?.x ?? 0),
            bow ? (startY + endY) / 2 + bow.y : apexY,
            spin,
            flight.kind === "token" ? 1 : 1.04
          ),
          opacity: 0.95,
          offset: timing.firstLeg / total,
          easing: CUBIC_IN
        },
        { transform: pose(endX, endY, 0, 1), opacity: 0.95, offset: (timing.firstLeg + timing.secondLeg) / total, easing: QUAD_IN },
        { transform: pose(endX, endY, 0, 0.8), opacity: 0, offset: 1 }
      ]
    : [{ ...start, easing: QUAD_OUT }, { transform: pose(endX, endY, 0, 1), opacity: 0 }];

  // Only the animation shows the element. Safari can paint a frame before it has
  // started one, and that frame must not show a card in the corner of the screen.
  el.style.opacity = "0";
  el.style.transform = start.transform;
  // Filling both ways keeps the card at its start while it waits for its turn.
  const animation = el.animate(keyframes, { delay: (flight.delay ?? 0) * 1000, duration: total * 1000, fill: "both" });
  const finish = () => {
    animation.oncancel = null;
    animation.onfinish = null;
    animation.cancel();
    el.remove();
    releaseEl(el);
  };
  animation.oncancel = finish;
  animation.onfinish = finish;
}

function pose(x: number, y: number, degrees: number, scale: number): string {
  return `translate(${x}px, ${y}px) rotate(${degrees}deg) scale(${scale})`;
}

/** Offset of the halfway point, to the left of the travel direction on screen. */
function sidewaysBow(startX: number, startY: number, endX: number, endY: number, lane: number): { x: number; y: number } {
  const dx = endX - startX;
  const dy = endY - startY;
  const distance = Math.hypot(dx, dy) || 1;
  const reach = lane * Math.min(110, distance * 0.3);
  return { x: (dy / distance) * reach, y: (-dx / distance) * reach };
}
