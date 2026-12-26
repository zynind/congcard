import { safeGet, safeSet } from "./storage";

export type PointerDevice = "mouse" | "trackpad" | "touch";
export type PointerSetting = "auto" | "mouse" | "trackpad";

const SETTING_KEY = "congcard:pointer-device";
const DETECTED_KEY = "congcard:pointer-detected";
/** One odd event proves nothing: momentum and fast wheels can imitate each other. */
const VOTES_NEEDED = 3;

let detected: "mouse" | "trackpad" | null = null;
let votes = 0;
let touching = false;
let position: { x: number; y: number } | null = null;

type WheelSample = Pick<WheelEvent, "deltaMode" | "deltaX" | "deltaY"> & { wheelDeltaY?: number };

/**
 * Browsers do not name the device, but its wheel events give it away. A wheel
 * turns in notches (lines, or wheelDelta in steps of 120) on one axis; a
 * trackpad glides in small pixel steps, often on both axes.
 */
export function classifyWheel(event: WheelSample): "mouse" | "trackpad" | null {
  if (event.deltaMode !== 0) return "mouse";
  if (event.deltaX !== 0 && event.deltaY !== 0) return "trackpad";
  const legacy = Math.abs(event.wheelDeltaY ?? 0);
  if (legacy === 0) return null;
  if (legacy % 120 === 0) return "mouse";
  return legacy === Math.abs(event.deltaY) * 3 ? "trackpad" : null;
}

function onWheel(event: WheelEvent): void {
  const kind = classifyWheel(event as WheelEvent & { wheelDeltaY?: number });
  if (!kind) return;
  votes = Math.max(-VOTES_NEEDED, Math.min(VOTES_NEEDED, votes + (kind === "trackpad" ? 1 : -1)));
  if (Math.abs(votes) < VOTES_NEEDED || detected === kind) return;
  detected = kind;
  safeSet(DETECTED_KEY, kind);
}

function onPointer(event: PointerEvent): void {
  touching = event.pointerType === "touch";
  position = { x: event.clientX, y: event.clientY };
}

export function watchPointerDevice(): () => void {
  const saved = safeGet(DETECTED_KEY);
  if (saved === "mouse" || saved === "trackpad") detected = saved;
  const options = { passive: true, capture: true };
  window.addEventListener("wheel", onWheel, options);
  window.addEventListener("pointermove", onPointer, options);
  window.addEventListener("pointerdown", onPointer, options);
  return () => {
    window.removeEventListener("wheel", onWheel, options);
    window.removeEventListener("pointermove", onPointer, options);
    window.removeEventListener("pointerdown", onPointer, options);
  };
}

export function pointerSetting(): PointerSetting {
  const saved = safeGet(SETTING_KEY);
  return saved === "mouse" || saved === "trackpad" ? saved : "auto";
}

export function setPointerSetting(setting: PointerSetting): void {
  safeSet(SETTING_KEY, setting);
}

/** Until something proves otherwise a cursor counts as a trackpad, so nobody is held back by a wrong guess. */
export function pointerDevice(): PointerDevice {
  if (touching) return "touch";
  const setting = pointerSetting();
  return setting === "auto" ? detected ?? "trackpad" : setting;
}

export function pointerPosition(): { x: number; y: number } | null {
  return position;
}

export function resetPointerDevice(): void {
  detected = null;
  votes = 0;
  touching = false;
  position = null;
}
