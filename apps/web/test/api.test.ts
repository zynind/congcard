import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
  const roomId = init?.method === "POST" ? "created" : `looked-up-${fetchMock.mock.calls.length}`;
  return new Response(JSON.stringify({ code: "ABC234", roomId }), { status: 200 });
});

describe("room lookup", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    fetchMock.mockClear();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("asks once when the landing page has just created or found the room", async () => {
    const { createRoom, resolveRoom } = await import("../src/lib/api");
    await createRoom();
    expect(await resolveRoom("abc234")).toMatchObject({ code: "ABC234", roomId: "created" });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Used once: a reload or a second visit asks the server again.
    expect((await resolveRoom("ABC234")).roomId).toBe("looked-up-2");
  });

  it("does not reuse another room or an old answer", async () => {
    const { createRoom, resolveRoom } = await import("../src/lib/api");
    await createRoom();
    await resolveRoom("XYZ789");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    await createRoom();
    vi.advanceTimersByTime(10_001);
    await resolveRoom("ABC234");
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});
