import { useSyncExternalStore } from "react";
import type { ActiveTable } from "./types";

let activeTable: ActiveTable | null = null;
const listeners = new Set<() => void>();

export function getActiveTable(): ActiveTable | null {
  return activeTable;
}

export function setActiveTable(table: ActiveTable | null): void {
  if (table === activeTable) return;
  activeTable = table;
  for (const listener of [...listeners]) listener();
}

export function subscribeActiveTable(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** True while the 3D table draws the felt and the piles, so the DOM versions step aside. */
export function useTable3dActive(): boolean {
  return useSyncExternalStore(subscribeActiveTable, () => activeTable !== null, () => false);
}
