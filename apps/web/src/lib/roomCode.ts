import { normalizeRoomCode, ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH, ROOM_CODE_PATTERN } from "@congcard/shared";

const INVALID_ROOM_CODE_CHARS = new RegExp(`[^${ROOM_CODE_ALPHABET}]`, "g");

export function formatRoomCodeInput(value: string): string {
  return normalizeRoomCode(value).replace(INVALID_ROOM_CODE_CHARS, "").slice(0, ROOM_CODE_LENGTH);
}

export function parseRoomCode(value: string): string | null {
  const code = normalizeRoomCode(value);
  return ROOM_CODE_PATTERN.test(code) ? code : null;
}
