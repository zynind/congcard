import { fireEvent, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RoundEndOverlay } from "../src/components/RoundEndOverlay";
import { useRoomStore } from "../src/lib/store";
import { gameSnapshot, player, renderBoard, renderWithIntl } from "./game-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  useRoomStore.getState().reset();
});

function wideScreen() {
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const media = matchMedia(query);
    if (query.includes("min-width: 1100px")) Object.defineProperty(media, "matches", { value: true });
    return media;
  });
}

const players = [
  player("Me", 0, { finishedRank: 2, cardCount: 0 }),
  player("Budi", 1, { score: 20 }),
  player("Rani", 2, { finishedRank: 1, cardCount: 0 }),
  player("Ayu", 3, { score: 10 })
];

describe("table tools", () => {
  it("keeps a single Last Stand list beside the table and restores it when a tool closes", () => {
    wideScreen();
    renderBoard(gameSnapshot({ players, currentPlayerId: "Ayu" }, { scoreTarget: "lastStand" }));
    const panel = within(screen.getByRole("complementary"));
    expect(panel.getByRole("heading", { name: "Scoreboard" })).toBeInTheDocument();
    const places = panel.getAllByText(/^#[12]$/);
    expect(places[0]?.parentElement).toHaveTextContent("Rani");
    expect(places[1]?.parentElement).toHaveTextContent("Me");
    expect(panel.getAllByText("4 cards")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "Viewers" }));
    expect(panel.getByRole("heading", { name: "Viewers" })).toBeInTheDocument();
    fireEvent.click(panel.getByRole("button", { name: "Close" }));
    expect(panel.getByRole("heading", { name: "Scoreboard" })).toBeInTheDocument();
  });

  it("opens scores on demand on a narrow screen and orders regular scores by points", () => {
    renderBoard(gameSnapshot({ players, self: { id: "visitor", role: "spectator", hand: [] } }));
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hide sidebar" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Show sidebar" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Scoreboard" }));
    const panel = within(screen.getByRole("complementary"));
    expect(panel.getByText("20").parentElement).toHaveTextContent("Budi");
    expect(panel.getByText("1").parentElement).toHaveTextContent("Budi");
  });

  it("hides and restores the docked sidebar on a wide screen and persists the preference", () => {
    wideScreen();
    const view = renderBoard(gameSnapshot({ players, currentPlayerId: "Ayu" }));
    expect(view.container.querySelector(".play-layout")).toHaveClass("is-docked");
    expect(screen.getByRole("complementary")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Hide sidebar" }));
    expect(view.container.querySelector(".play-layout")).not.toHaveClass("is-docked");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();
    expect(window.localStorage.getItem("congcard:sidebar-hidden")).toBe("1");

    // Floating tools stay accessible while the sidebar is collapsed.
    fireEvent.click(screen.getByRole("button", { name: "Viewers" }));
    expect(within(screen.getByRole("complementary")).getByRole("heading", { name: "Viewers" })).toBeInTheDocument();

    // Re-mounting restores the saved hidden preference.
    view.unmount();
    const reopened = renderBoard(gameSnapshot({ players, currentPlayerId: "Ayu" }));
    expect(reopened.container.querySelector(".play-layout")).not.toHaveClass("is-docked");
    expect(screen.queryByRole("complementary")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show sidebar" }));
    expect(reopened.container.querySelector(".play-layout")).toHaveClass("is-docked");
    expect(screen.getByRole("complementary")).toBeInTheDocument();
    expect(window.localStorage.getItem("congcard:sidebar-hidden")).toBeNull();
  });
});

it("keeps the round controls outside the scrolling list for a ten-player finish", () => {
  const seats = Array.from({ length: 10 }, (_, index) => player(index ? `Bot ${index}` : "Me", index));
  const snapshot = gameSnapshot({
    phase: "roundEnd",
    roundWinnerId: "Me",
    players: seats,
    lastStandPlacements: seats.map(({ id }, index) => ({
      playerId: id, rank: index + 1, finishedAt: index, isLoser: index === 9
    }))
  }, { scoreTarget: "lastStand" });
  const send = vi.fn();
  renderWithIntl(<RoundEndOverlay snapshot={snapshot} send={send} onLeave={vi.fn()} />);
  const dialog = screen.getByRole("dialog", { name: "Round finished!" });
  const content = dialog.querySelector(".round-end-content");
  expect(content).toContainElement(screen.getByText("Lost"));
  expect(content).toContainElement(screen.getByRole("log"));
  const next = screen.getByRole("button", { name: "Start next round" });
  expect(content).not.toContainElement(next);
  fireEvent.click(next);
  expect(send).toHaveBeenCalledWith("game.start");
});
