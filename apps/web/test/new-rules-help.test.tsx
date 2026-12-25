import { act, fireEvent, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_ROOM_SETTINGS, type RoomSettings } from "@congcard/shared";
import { CardsModal } from "../src/components/CardsModal";
import { ChallengeModal } from "../src/components/ChallengeModal";
import { GameEventOverlay } from "../src/components/GameEventOverlay";
import { PlayerSeat } from "../src/components/PlayerSeat";
import { RulesModal } from "../src/components/RulesModal";
import type { UiEvent } from "../src/lib/events";
import { useRoomStore } from "../src/lib/store";
import { card, gameSnapshot, player, renderBoard, renderWithIntl } from "./game-fixtures";

const settings = (overrides: Partial<RoomSettings>): RoomSettings => ({ ...DEFAULT_ROOM_SETTINGS, ...overrides });

afterEach(() => useRoomStore.getState().reset());

describe("rules help", () => {
  const openRules = (overrides: Partial<RoomSettings>) =>
    renderWithIntl(<RulesModal open onClose={vi.fn()} settings={settings(overrides)} />);

  it("explains 0-7, deflect and teams when they apply", () => {
    openRules({ modeId: "zeroSeven", deflectEnabled: true, teamsEnabled: true });

    expect(screen.getByText(/^0-7 mode uses/)).toBeInTheDocument();
    expect(screen.getByText(/^Seven lets the player pick/)).toBeInTheDocument();
    expect(screen.getByText(/^Zero passes every hand/)).toBeInTheDocument();
    expect(screen.getByText(/^Deflect is on/)).toBeInTheDocument();
    expect(screen.getByText(/^2v2 teams are on/)).toBeInTheDocument();
    expect(screen.getByText(/both partners score/)).toBeInTheDocument();
    expect(screen.queryByText(/the next player simply draws/)).not.toBeInTheDocument();
  });

  it("leaves them out of a plain Standard room", () => {
    openRules({});

    expect(screen.queryByText(/Deflect is on|2v2 teams are on|^Seven lets|^Zero passes/)).not.toBeInTheDocument();
    expect(screen.getByText(/the next player simply draws/)).toBeInTheDocument();
  });

  it("describes 0 and 7 in the card list only in 0-7 mode", () => {
    const show = (modeId: string) => renderWithIntl(<CardsModal open onClose={vi.fn()} modeId={modeId} settings={settings({ deflectEnabled: true })} />);

    const zeroSeven = show("zeroSeven");
    fireEvent.mouseEnter(screen.getByLabelText("Play red 7").closest(".card-preview-wrapper")!);
    expect(screen.getByText("Swaps your hand with a player you choose")).toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByLabelText("Play red Skip").closest(".card-preview-wrapper")!);
    expect(screen.getByText(/passes your draw penalty/)).toBeInTheDocument();
    zeroSeven.unmount();

    show("standard");
    fireEvent.mouseEnter(screen.getByLabelText("Play red 7").closest(".card-preview-wrapper")!);
    expect(screen.queryByText("Swaps your hand with a player you choose")).not.toBeInTheDocument();
  });
});

describe("challenge with deflect", () => {
  const challenge = (rules: Partial<RoomSettings>) =>
    renderWithIntl(
      <ChallengeModal
        send={vi.fn()}
        snapshot={gameSnapshot(
          {
            activeColor: "blue",
            pendingChallenge: { offenderId: "Budi", challengerId: "Me", declaredColor: "blue", drawCount: 4 },
            pendingStack: { kind: "wild4", targetPlayerId: "Me", totalDraw: 4, challengeable: true, offenderId: "Budi" },
            self: { id: "Me", role: "player", hand: [card("w4", null, "wild4"), card("skip", "blue", "skip")] }
          },
          rules
        )}
      />
    );

  it("offers only the answer the room allows", () => {
    challenge({ deflectEnabled: true });

    expect(screen.getByText("You can also deflect it with a Skip or Reverse in Blue.")).toBeInTheDocument();
    expect(screen.queryByText(/You can also play one Wild/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Take 4" })).toBeEnabled();
  });

  it("keeps the stacking hint when stacking is on", () => {
    challenge({ stackingEnabled: true });

    expect(screen.getByText(/You can also play one Wild \+4/)).toBeInTheDocument();
    expect(screen.queryByText(/deflect it/)).not.toBeInTheDocument();
  });
});

describe("penalty with only deflect on", () => {
  it("lets you take the cards or play the deflecting card, without mentioning a stack", async () => {
    const { send } = renderBoard(
      gameSnapshot(
        {
          activeColor: "blue",
          discardTop: card("top", "blue", "draw2"),
          pendingStack: { kind: "draw2", targetPlayerId: "Me", totalDraw: 2 },
          self: { id: "Me", role: "player", hand: [card("skip", "blue", "skip"), card("d2", "red", "draw2"), card("d2b", "green", "draw2")] }
        },
        { deflectEnabled: true, batchEnabled: true }
      )
    );

    expect(await screen.findByLabelText("Play blue Skip")).toBeEnabled();
    expect(screen.getByLabelText("Play red +2")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Batch" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByLabelText("Play blue Skip"));
    expect(send).toHaveBeenCalledWith("game.playCard", { cardId: "skip" });
    fireEvent.click(await screen.findByRole("button", { name: "Take +2" }));
    expect(send).toHaveBeenCalledWith("game.drawCard");
    expect(document.body.textContent).not.toMatch(/stack/i);
  });
});

describe("event toasts", () => {
  const show = (event: UiEvent) => {
    useRoomStore.setState({ snapshot: gameSnapshot(), events: [event] });
    renderWithIntl(<GameEventOverlay />);
  };

  it.each([
    [{ id: 1, type: "handSwap", actorName: "Budi", targetName: "Rani" }, "Budi swapped hands with Rani"],
    [{ id: 1, type: "handSwap", actorName: "Budi", targetName: "Me", selfRole: "target" }, "Budi swapped hands with you"],
    [{ id: 1, type: "handRotate", actorName: "Budi" }, "Budi moved every hand one seat"],
    [{ id: 1, type: "deflect", actorName: "Me", targetName: "Rani", selfRole: "actor" }, "You passed the penalty to Rani"],
    [{ id: 1, type: "stack", totalDraw: 2, level: 1, stackable: true, targetName: "Rani" }, "Stack is growing"],
    [{ id: 1, type: "stack", totalDraw: 2, level: 1, stackable: false, targetName: "Rani" }, "The penalty is on Rani"],
    [{ id: 1, type: "stack", totalDraw: 2, level: 1, stackable: false, targetName: "Me", self: true }, "The penalty is on you"]
  ] as Array<[UiEvent, string]>)("describes %o", (event, text) => {
    show(event);
    expect(screen.getByText(text)).toBeInTheDocument();
  });
});

describe("team seats", () => {
  it("shows the team letter next to the name", () => {
    renderWithIntl(<PlayerSeat player={player("Rani", 2, { team: 1 })} />);
    expect(screen.getByRole("img", { name: "Team B" })).toHaveTextContent("B");
  });

  it("does not flag a partner's One window as catchable", () => {
    const players = [player("Me", 0, { team: 0 }), player("Budi", 1, { team: 1 }), player("Rani", 2, { team: 0 })];
    useRoomStore.setState({ snapshot: gameSnapshot({ players }) });
    renderWithIntl(<>{players.slice(1).map((item) => <PlayerSeat key={item.id} player={item} oneOpen />)}</>);

    expect(screen.getByText("Budi").closest(".tableseat")).toHaveClass("pulse-red");
    expect(screen.getByText("Rani").closest(".tableseat")).not.toHaveClass("pulse-red");
  });

  it("does not shake a seat for cards received in an exchange", () => {
    const swapping = gameSnapshot({ pendingHandSwap: { id: 1, kind: "swap", phase: "moving", actorId: "Me", targetId: "Budi", startsAt: 1, resolvesAt: 2 } });
    useRoomStore.setState({ snapshot: swapping });
    function Seat() {
      const count = useRoomStore((state) => state.snapshot?.players[1]?.cardCount ?? 0);
      return <PlayerSeat player={player("Budi", 1, { cardCount: count })} />;
    }
    renderWithIntl(<Seat />);
    const seat = screen.getByText("Budi").closest(".tableseat");
    const withCards = (cardCount: number) => gameSnapshot({ players: [player("Me", 0), player("Budi", 1, { cardCount })] });

    act(() => useRoomStore.setState({ snapshot: withCards(9) }));
    expect(seat).not.toHaveClass("shake");
    act(() => useRoomStore.setState({ snapshot: withCards(13) }));
    expect(seat).toHaveClass("shake");
  });
});
