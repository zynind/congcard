import { API_BASE_URL } from "./config";
import { parseRoomCode } from "./roomCode";

export interface RoomLookup {
  code: string;
  roomId: string;
}

/** The lookup that is about to be used: the landing page resolves a room right before it opens it. */
let justResolved: (RoomLookup & { at: number }) | null = null;
const LOOKUP_REUSE_MS = 10_000;

function remember(lookup: RoomLookup): RoomLookup {
  justResolved = { ...lookup, at: Date.now() };
  return lookup;
}

function takeRemembered(code: string): RoomLookup | null {
  const lookup = justResolved;
  justResolved = null;
  return lookup && lookup.code === code && Date.now() - lookup.at < LOOKUP_REUSE_MS ? lookup : null;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export async function createRoom(): Promise<RoomLookup> {
  const response = await fetch(`${API_BASE_URL}/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({})
  });

  if (!response.ok) {
    throw await readError(response, "Room could not be created.");
  }

  return remember((await response.json()) as RoomLookup);
}

export async function resolveRoom(code: string): Promise<RoomLookup> {
  const roomCode = parseRoomCode(code);
  if (!roomCode) {
    throw new ApiError("Enter a valid 6-character room code.", 400, "invalid_room_code");
  }

  const known = takeRemembered(roomCode);
  if (known) {
    return known;
  }

  const response = await fetch(`${API_BASE_URL}/rooms/${encodeURIComponent(roomCode)}`);

  if (!response.ok) {
    throw await readError(response, "Room was not found.");
  }

  return remember((await response.json()) as RoomLookup);
}

async function readError(response: Response, fallback: string): Promise<ApiError> {
  try {
    const payload = (await response.json()) as { message?: string; code?: string };
    return new ApiError(payload.message ?? `${fallback} (${response.status})`, response.status, payload.code);
  } catch {
    return new ApiError(`${fallback} (${response.status})`, response.status);
  }
}
