"use client";

import { useEffect, useRef, useState } from "react";
import type { GameSnapshot } from "@congcard/shared";
import { anchorRect } from "@/lib/anchors";
import { afterFirstPaint } from "@/lib/idle";
import { GOLD_CHIPS } from "@/lib/table3d/palette";
import { WIN_BURST_COUNT } from "@/lib/table3d/particles";
import { parkTable, takeParkedTable } from "@/lib/table3d/parking";
import { getActiveTable, setActiveTable, useTable3dActive } from "@/lib/table3d/registry";
import type { Table3d, Table3dOptions } from "@/lib/table3d/scene";
import { tableStateFromSnapshot } from "@/lib/table3d/state";
import { blockTable3d, canCreateWebGL2, isTable3dBlocked } from "@/lib/table3d/support";
import { useGraphicsPreset } from "./AnimationProvider";

const WIN_BURST_DELAY_MS = 150;
const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

const loadScene = () => import("@/lib/table3d/scene");

/** For players with high graphics, before the game starts. Whoever cannot have the 3D table does not load it. */
export function preloadTable3d(manual = false): void {
  if ((!manual && window.matchMedia(REDUCED_MOTION).matches) || isTable3dBlocked() || !canCreateWebGL2(manual)) return;
  loadScene().catch(() => undefined);
}

function useMotionAllowed(): boolean {
  const [allowed, setAllowed] = useState(false);
  useEffect(() => {
    const query = window.matchMedia(REDUCED_MOTION);
    const update = () => setAllowed(!query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return allowed;
}

/**
 * Draws the table behind the DOM board. Mount it as the first child of the
 * positioned .board section; until the scene is ready, and whenever it cannot
 * run, RoundTable keeps showing its flat table.
 */
export function TableScene({ snapshot }: { snapshot: GameSnapshot }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<Table3d | null>(null);
  const snapshotRef = useRef(snapshot);
  const active = useTable3dActive();
  const { tier, manualTier, reloadNonce, reportLag } = useGraphicsPreset();
  const reportLagRef = useRef(reportLag);
  reportLagRef.current = reportLag;
  const motionAllowed = useMotionAllowed();
  const enabled = tier === "high" && (motionAllowed || manualTier);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  useEffect(() => {
    const host = hostRef.current;
    if (!host || !enabled || isTable3dBlocked()) return;

    let cancelled = false;
    let table: Table3d | null = null;
    const options: Table3dOptions = {
      host,
      onReady: () => setActiveTable(table),
      onFail: (reason) => {
        console.warn("[table3d] falling back to flat table:", reason);
        if (getActiveTable() === table) setActiveTable(null);
        tableRef.current = null;
        if (reason === "slow") {
          blockTable3d();
          reportLagRef.current();
        }
      }
    };
    const adopt = (next: Table3d) => {
      table = next;
      tableRef.current = next;
      next.sync(tableStateFromSnapshot(snapshotRef.current));
    };
    const start = async () => {
      if (!canCreateWebGL2(manualTier)) return;
      const { createTable3d } = await loadScene();
      if (cancelled) return;
      const created = await createTable3d(options);
      if (cancelled) {
        created.dispose();
        return;
      }
      adopt(created);
    };

    let cancelStart = () => {};
    const waiting = takeParkedTable();
    if (waiting) {
      waiting.attach(options);
      adopt(waiting);
    } else {
      cancelStart = afterFirstPaint(() => {
        // A failed download or a refused context leaves the flat table in place.
        start().catch((error) => console.warn("[table3d] startup failed:", error));
      });
    }

    return () => {
      cancelled = true;
      cancelStart();
      if (table && getActiveTable() === table) setActiveTable(null);
      tableRef.current = null;
      // Still enabled means the board only left the page, usually for the next deal.
      if (table?.alive && enabledRef.current) parkTable(table);
      else table?.dispose();
    };
  }, [enabled, manualTier, reloadNonce]);

  useEffect(() => {
    const previous = snapshotRef.current;
    snapshotRef.current = snapshot;
    tableRef.current?.sync(tableStateFromSnapshot(snapshot));
    if (previous.phase === "playing" && (snapshot.phase === "roundEnd" || snapshot.phase === "gameEnd")) {
      celebrate(snapshot);
    }
  }, [snapshot]);

  return <div ref={hostRef} className="table3d-layer" data-state={active ? "on" : "off"} aria-hidden="true" />;
}

function celebrate(snapshot: GameSnapshot): void {
  const winnerId = snapshot.roundWinnerId;
  if (!winnerId) return;
  const team = snapshot.roundScore?.winnerTeam;
  const winners = snapshot.players.filter(
    (player) => player.id === winnerId || (team !== undefined && player.team === team)
  );
  for (const player of winners) {
    const rect =
      anchorRect(`seat:${player.id}`) ?? (player.id === snapshot.self?.id ? anchorRect("hand") : null);
    if (!rect) continue;
    getActiveTable()?.burst({
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      colors: GOLD_CHIPS,
      count: Math.floor(WIN_BURST_COUNT / winners.length),
      spread: 420,
      lift: 340,
      delayMs: WIN_BURST_DELAY_MS
    });
  }
}
