import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";
import { mergeRoomSettings, roomSettingsUpdateSchema, type GameSnapshot, type PublicPlayer } from "@congcard/shared";
import messages from "../messages/en.json";
import { Lobby } from "../src/components/RoomClient";

function player(overrides: Partial<PublicPlayer> & { id: string; seat: number }): PublicPlayer {
  const { id, seat, ...rest } = overrides;

  return {
    id,
    nickname: id,
    avatarId: "sun",
    seat,
    cardCount: 0,
    score: 0,
    connected: true,
    away: false,
    isHost: false,
    ready: false,
    calledOne: false,
    autoPlay: false,
    missedDisconnectedTurns: 0,
    ping: 0,
    ...rest
  };
}

function snapshot(overrides: Partial<GameSnapshot> = {}): GameSnapshot {
  return {
    seq: 1,
    code: "ABC123",
    phase: "lobby",
    settings: {
      modeId: "standard",
      maxPlayers: 10,
      turnTimeoutSec: 30,
      scoreTarget: 0,
      allowMidGameJoin: true,
      jumpInEnabled: false,
      stackingEnabled: false,

      deflectEnabled: false,

      teamsEnabled: false,
      challengeEnabled: true,
      callEnabled: true,
      batchEnabled: false,
      keyboardShortcutsEnabled: true,
      absentPlayerAction: "draw",
      autoPlayCallOne: false,
      deckBoxes: 1,
      modeOptions: {}
    },
    players: [
      player({ id: "host", seat: 0, isHost: true }),
      player({ id: "guest", seat: 1 })
    ],
    viewers: [],
    self: { id: "host", role: "player", hand: [] },
    direction: 1,
    roundNumber: 1,
    drawPileCount: 108,
    actionLog: [],
    ...overrides
  };
}

function LobbyHarness({ initial = snapshot() }: { initial?: GameSnapshot }) {
  const [state, setState] = useState<GameSnapshot>(initial);

  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <Lobby
        snapshot={state}
        code={state.code}
        send={(type, payload) => {
          if (type !== "room.updateSettings") {
            return;
          }

          const update = roomSettingsUpdateSchema.parse(payload ?? {});
          setState((previous) => ({
            ...previous,
            settings: mergeRoomSettings({ ...previous.settings, ...update })
          }));
        }}
      />
    </NextIntlClientProvider>
  );
}

describe("Lobby settings", () => {
  it("opens and closes the phone settings without resetting the host's choices", () => {
    render(<LobbyHarness />);
    const toggle = screen.getByRole("button", { name: "Room settings" });
    const lobby = toggle.closest(".lobby-layout");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(lobby).toHaveAttribute("data-settings-open");
    fireEvent.click(screen.getByText("Enable stacking"));
    fireEvent.click(toggle);
    expect(lobby).not.toHaveAttribute("data-settings-open");
    fireEvent.click(toggle);
    expect(screen.getByText("Enable stacking").closest("label")?.querySelector("input")).toBeChecked();
  });

  it("keeps Jump In and Stacking enabled together across incremental updates", () => {
    render(<LobbyHarness />);

    expect(screen.getByText("Players").closest("section")).toHaveClass("lobby-layout");
    expect(screen.getByRole("button", { name: /Copy code/ }).closest("div")).toHaveClass("lobby-actions");

    const jumpIn = screen.getByText("Enable Jump In").closest("label")?.querySelector("input") as HTMLInputElement | null;
    const stacking = screen.getByText("Enable stacking").closest("label")?.querySelector("input") as HTMLInputElement | null;

    expect(jumpIn).not.toBeNull();
    expect(stacking).not.toBeNull();
    expect(jumpIn).not.toBeChecked();
    expect(stacking).not.toBeChecked();
    expect(jumpIn).toBeEnabled();
    expect(stacking).toBeEnabled();

    fireEvent.click(jumpIn!);
    expect(jumpIn).toBeChecked();
    expect(stacking).not.toBeChecked();

    fireEvent.click(stacking!);
    expect(jumpIn).toBeChecked();
    expect(stacking).toBeChecked();
    expect(jumpIn).toBeEnabled();
    expect(stacking).toBeEnabled();
  });

  it("switches One and Catch defaults for Last Stand and Chaos", () => {
    render(<LobbyHarness />);

    expect(mergeRoomSettings({ modeId: "chaos" }).callEnabled).toBe(false);
    expect(mergeRoomSettings({ modeId: "chaos" }).deckBoxes).toBe(2);

    const scoreTarget = screen.getByText("Score target").closest("label")?.querySelector("select") as HTMLSelectElement | null;
    const deckBoxes = screen.getByText("Card boxes").closest("label")?.querySelector("select") as HTMLSelectElement | null;
    const call = screen.getByText("Enable One and Catch").closest("label")?.querySelector("input") as HTMLInputElement | null;

    expect(scoreTarget).not.toBeNull();
    expect(deckBoxes).not.toBeNull();
    expect(call).not.toBeNull();
    expect(call).toBeChecked();

    fireEvent.change(scoreTarget!, { target: { value: "lastStand" } });
    expect(call).not.toBeChecked();

    fireEvent.change(scoreTarget!, { target: { value: "0" } });
    expect(call).toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Chaos" }));
    expect(call).not.toBeChecked();
    expect(deckBoxes).toHaveValue("2");
    expect(deckBoxes?.querySelector('option[value="1"]')).toBeDisabled();
    expect(screen.getByText("Minimum for this lobby: 2. One Chaos box contains 128 cards.")).toBeInTheDocument();

    // Changing score target in Chaos mode must keep callEnabled off by default
    fireEvent.change(scoreTarget!, { target: { value: "500" } });
    expect(call).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "Standard" }));
    expect(call).toBeChecked();
  });

  it("configures Chaos special cards by percentage and includes ThrowUp in the estimate", () => {
    render(<LobbyHarness />);

    fireEvent.click(screen.getByRole("button", { name: "Chaos" }));

    const spawn = screen.getByText("Special card spawn").closest("label")?.querySelector("select") as HTMLSelectElement;
    expect(spawn).toHaveValue("fixed");
    fireEvent.change(spawn, { target: { value: "percentage" } });

    const percent = screen.getByText("Special card percentage").closest("label")?.querySelector("input") as HTMLInputElement;
    expect(percent).toHaveValue(16);
    fireEvent.change(percent, { target: { value: "25" } });

    expect(percent).toHaveValue(25);
    expect(screen.getByText("25% of 256 Chaos cards becomes special, including ThrowUp. Estimated total: 64 cards.")).toBeInTheDocument();
  });

  it("keeps Batch Cards disabled by default and independently configurable", () => {
    render(<LobbyHarness />);

    const batch = screen.getByText("Enable Batch Cards").closest("label")?.querySelector("input") as HTMLInputElement | null;
    const stacking = screen.getByText("Enable stacking").closest("label")?.querySelector("input") as HTMLInputElement | null;

    expect(batch).not.toBeNull();
    expect(batch).not.toBeChecked();
    fireEvent.click(batch!);
    expect(batch).toBeChecked();
    expect(stacking).not.toBeChecked();
  });

  it("keeps keyboard shortcuts enabled by default and independently configurable", () => {
    render(<LobbyHarness />);

    const shortcuts = screen.getByText("Enable keyboard shortcuts").closest("label")?.querySelector("input") as HTMLInputElement | null;
    const batch = screen.getByText("Enable Batch Cards").closest("label")?.querySelector("input") as HTMLInputElement | null;

    expect(shortcuts).not.toBeNull();
    expect(shortcuts).toBeChecked();
    expect(shortcuts).toBeEnabled();

    fireEvent.click(shortcuts!);
    expect(shortcuts).not.toBeChecked();
    expect(batch).not.toBeChecked();

    fireEvent.click(shortcuts!);
    expect(shortcuts).toBeChecked();
  });

  it("allows only the host to change keyboard shortcuts", () => {
    const guestSnapshot = snapshot({ self: { id: "guest", role: "player", hand: [] } });

    function GuestHarness() {
      return (
        <NextIntlClientProvider locale="en" messages={messages}>
          <Lobby snapshot={guestSnapshot} code={guestSnapshot.code} send={() => undefined} />
        </NextIntlClientProvider>
      );
    }

    render(<GuestHarness />);

    const shortcuts = screen.getByText("Enable keyboard shortcuts").closest("label")?.querySelector("input") as HTMLInputElement | null;
    expect(shortcuts).toBeDisabled();
  });

  it("configures away and offline behavior independently", () => {
    render(<LobbyHarness />);

    const action = screen.getByText("Away / offline behavior").closest("label")?.querySelector("select") as HTMLSelectElement | null;

    expect(action).not.toBeNull();
    expect(action).toHaveValue("draw");
    expect(screen.queryByText("Autoplay calls One")).not.toBeInTheDocument();

    fireEvent.change(action!, { target: { value: "autoplay" } });
    const callOne = screen.getByText("Autoplay calls One").closest("label")?.querySelector("input") as HTMLInputElement | null;
    expect(callOne).not.toBeNull();
    expect(callOne).not.toBeChecked();

    fireEvent.click(callOne!);
    expect(callOne).toBeChecked();

    fireEvent.change(action!, { target: { value: "none" } });
    expect(screen.queryByText("Autoplay calls One")).not.toBeInTheDocument();
    expect(screen.getByText("Enable stacking").closest("label")?.querySelector("input")).toBeEnabled();
  });

  it("offers 0-7 as a working mode", () => {
    render(<LobbyHarness />);

    const option = screen.getByRole("button", { name: "0-7" });
    expect(option).toBeEnabled();
    fireEvent.click(option);
    expect(option).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("checkbox", { name: /Enable One and Catch/ })).toBeChecked();
  });

  it("shows guests the rules without letting them change the mode", () => {
    const state = snapshot({ self: { id: "guest", role: "player", hand: [] } });
    const send = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <Lobby snapshot={state} code={state.code} send={send} />
      </NextIntlClientProvider>
    );
    const flip = screen.getByRole("button", { name: "Flip" });
    expect(flip).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Random mode" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show Flip rules" }));
    expect(flip).toHaveAccessibleDescription(messages.lobby.modeRules.flip);
    fireEvent.click(screen.getByRole("button", { name: "Show Flip front" }));
    expect(flip).toHaveAccessibleDescription("7 starting cards");
    expect(send).not.toHaveBeenCalled();
  });

  it("waits for confirmation and shuffles to a different mode in one request", () => {
    const state = snapshot();
    const send = vi.fn();
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <Lobby snapshot={state} code={state.code} send={send} />
      </NextIntlClientProvider>
    );
    fireEvent.click(screen.getByRole("button", { name: "Show Chaos rules" }));
    fireEvent.click(screen.getByRole("button", { name: "Random mode" }));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith("room.updateSettings", expect.objectContaining({ modeId: expect.stringMatching(/^(zeroSeven|flip|chaos)$/) }));
    expect(screen.getByRole("button", { name: "Standard" })).toHaveAttribute("aria-pressed", "true");
  });

  it("toggles deflect on its own", () => {
    render(<LobbyHarness />);

    const deflect = screen.getByRole("checkbox", { name: /Deflect penalties/ });
    expect(deflect).not.toBeChecked();
    fireEvent.click(deflect);
    expect(deflect).toBeChecked();
    expect(screen.getByRole("checkbox", { name: /Enable stacking/ })).not.toBeChecked();
  });
});

describe("Lobby teams", () => {
  const four = (teams: Array<0 | 1 | undefined>) =>
    teams.map((team, index) => player({ id: `p${index}`, seat: index, isHost: index === 0, team }));

  function renderTeams(overrides: Partial<GameSnapshot>, settings: Partial<GameSnapshot["settings"]> = {}) {
    const send = vi.fn();
    const base = snapshot({ self: { id: "p0", role: "player", hand: [] }, ...overrides });
    const state = { ...base, settings: { ...base.settings, teamsEnabled: true, maxPlayers: 4, ...settings } };
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <Lobby snapshot={state} code={state.code} send={send} />
      </NextIntlClientProvider>
    );
    return send;
  }

  it("is available only where teams can work", () => {
    render(<LobbyHarness />);

    const teams = screen.getByRole("checkbox", { name: /2v2 teams/ });
    const maxPlayers = screen.getByLabelText("Max players");
    expect(teams).toBeEnabled();

    fireEvent.click(teams);
    expect(teams).toBeChecked();
    expect(maxPlayers).toBeDisabled();
    expect(maxPlayers).toHaveValue("4");

    fireEvent.click(screen.getByRole("button", { name: "Chaos" }));
    expect(teams).toBeDisabled();
    expect(teams).not.toBeChecked();
    expect(maxPlayers).toBeEnabled();

    fireEvent.click(screen.getByRole("button", { name: "Standard" }));
    fireEvent.change(screen.getByLabelText("Score target"), { target: { value: "lastStand" } });
    expect(teams).toBeDisabled();
  });

  it("cannot be switched on with more than four players", () => {
    const players = Array.from({ length: 5 }, (_, index) => player({ id: `p${index}`, seat: index, isHost: index === 0 }));
    render(<LobbyHarness initial={snapshot({ players, self: { id: "p0", role: "player", hand: [] } })} />);

    expect(screen.getByRole("checkbox", { name: /2v2 teams/ })).toBeDisabled();
  });

  it("marks every player's team and lets you switch your own", () => {
    const send = renderTeams({ players: four([0, 1, 0, 1]) });

    expect(screen.getAllByRole("img", { name: "Team A" })).toHaveLength(2);
    expect(screen.getAllByRole("img", { name: "Team B" })).toHaveLength(2);

    const teamA = screen.getByRole("button", { name: "Team A" });
    const teamB = screen.getByRole("button", { name: "Team B" });
    expect(teamA).toHaveAttribute("aria-pressed", "true");
    expect(teamB).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(teamA);
    expect(send).not.toHaveBeenCalled();
    fireEvent.click(teamB);
    expect(send).toHaveBeenCalledWith("room.setTeam", { team: 1 });
  });

  it("names the reason a team game cannot start", () => {
    renderTeams({ players: four([0, 1, 0]) });
    expect(screen.getByRole("button", { name: "Teams need 4 players" })).toBeDisabled();
  });

  it("asks for two against two before starting", () => {
    renderTeams({ players: four([0, 1, 0, 0]) });
    expect(screen.getByRole("button", { name: "Teams must be 2 against 2" })).toBeDisabled();
  });

  it("starts a balanced team game", () => {
    const send = renderTeams({ players: four([0, 1, 1, 0]) });
    fireEvent.click(screen.getByRole("button", { name: "Start game" }));
    expect(send).toHaveBeenCalledWith("game.start");
  });
});
