import { render, screen } from "@testing-library/react";
import { useEffect } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RoomFromUrl } from "@/components/RoomFromUrl";
import { roomCodeFromPath } from "@/lib/roomCode";

const address = vi.hoisted(() => ({ pathname: "/room", replace: vi.fn() }));
const left = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => {
  const router = { replace: address.replace };
  return { usePathname: () => address.pathname, useRouter: () => router };
});
vi.mock("@/components/RoomClient", () => ({
  RoomClient: function RoomClient({ code }: { code: string }) {
    useEffect(() => () => left(code), [code]);
    return <p>in {code}</p>;
  }
}));

beforeEach(() => vi.clearAllMocks());

describe("room address", () => {
  it("reads the code as it was typed", () => {
    expect(roomCodeFromPath("/room/ABC234")).toBe("ABC234");
    expect(roomCodeFromPath("/room/abc234/")).toBe("ABC234");
    expect(roomCodeFromPath("/room/%20abc234")).toBe("ABC234");
    expect(roomCodeFromPath("/room/%E0%A4%A")).toBe("%E0%A4%A");
    for (const other of ["/", "/room", "/room/", "/room/a/b", "/rooms/ABC234"]) expect(roomCodeFromPath(other), other).toBe("");
  });

  it("stays in the room until another code comes", () => {
    address.pathname = "/room/ABC234";
    const { rerender } = render(<RoomFromUrl />);
    expect(screen.getByText("in ABC234")).toBeInTheDocument();

    address.pathname = "/";
    rerender(<RoomFromUrl />);
    expect(screen.getByText("in ABC234")).toBeInTheDocument();
    expect(left).not.toHaveBeenCalled();
    expect(address.replace).not.toHaveBeenCalled();

    address.pathname = "/room/XYZ567";
    rerender(<RoomFromUrl />);
    expect(screen.getByText("in XYZ567")).toBeInTheDocument();
    expect(left.mock.calls).toEqual([["ABC234"]]);
  });

  it("goes home without a code", () => {
    address.pathname = "/room";
    const { container } = render(<RoomFromUrl />);
    expect(container).toBeEmptyDOMElement();
    expect(address.replace).toHaveBeenCalledWith("/");
  });
});
