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

export async function createRoom(): Promise<RoomLookup> {
  const response = await fetch(`${API_BASE_URL}/rooms`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({})
  });

  if (!response.ok) {
    throw new Error(await readError(response, "Room could not be created."));
  }

  return remember((await response.json()) as RoomLookup);
}

export async function resolveRoom(code: string): Promise<RoomLookup> {
  const roomCode = parseRoomCode(code);
  if (!roomCode) {
    throw new Error("Enter a valid 6-character room code.");
  }

  const known = takeRemembered(roomCode);
  if (known) {
    return known;
  }

  const response = await fetch(`${API_BASE_URL}/rooms/${encodeURIComponent(roomCode)}`);

  if (!response.ok) {
    throw new Error(await readError(response, "Room was not found."));
  }

  return remember((await response.json()) as RoomLookup);
}

async function readError(response: Response, fallback: string): Promise<string> {
  try {
    const payload = (await response.json()) as { message?: string };
    return payload.message ?? `${fallback} (${response.status})`;
  } catch {
    return `${fallback} (${response.status})`;
  }
}
