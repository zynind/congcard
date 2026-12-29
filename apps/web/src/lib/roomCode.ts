import { normalizeRoomCode, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, ROOM_CODE_PATTERN } from "@congcard/shared/protocol";

const INVALID_ROOM_CODE_CHARS = new RegExp(`[^${ROOM_CODE_ALPHABET}]`, "g");

export function formatRoomCodeInput(value: string): string {
  return normalizeRoomCode(value).replace(INVALID_ROOM_CODE_CHARS, "").slice(0, ROOM_CODE_LENGTH);
}

export function parseRoomCode(value: string): string | null {
  const code = normalizeRoomCode(value);
  return ROOM_CODE_PATTERN.test(code) ? code : null;
}

/** The code in /room/CODE as it was typed, valid or not; empty for any other address. */
export function roomCodeFromPath(pathname: string): string {
  const segment = /^\/room\/([^/]+)\/?$/.exec(pathname)?.[1] ?? "";
  try {
    return normalizeRoomCode(decodeURIComponent(segment));
  } catch {
    return normalizeRoomCode(segment);
  }
}
