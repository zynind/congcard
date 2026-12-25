import type { Table3d } from "./scene";

/** Longer than a deal takes, short enough to free the graphics memory soon after someone leaves. */
export const PARK_MS = 120_000;

let parked: Table3d | null = null;
let timer: number | undefined;

/**
 * The board leaves the page while cards are dealt. Building a new context,
 * shaders and textures every round would stall the first turn, so the table waits here.
 */
export function parkTable(table: Table3d): void {
  dropParkedTable();
  table.detach();
  parked = table;
  timer = window.setTimeout(dropParkedTable, PARK_MS);
}

export function takeParkedTable(): Table3d | null {
  const table = parked;
  parked = null;
  window.clearTimeout(timer);
  return table?.alive ? table : null;
}

export function dropParkedTable(): void {
  takeParkedTable()?.dispose();
}
