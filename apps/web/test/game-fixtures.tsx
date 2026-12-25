import type { ReactNode } from "react";
import { render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import type { Card, GameSnapshot } from "@congcard/shared";
import { vi } from "vitest";
import messages from "../messages/en.json";
import { Board } from "../src/components/RoomClient";
import { useRoomStore } from "../src/lib/store";

export { card, gameSnapshot, player } from "./snapshot-fixtures";

export function withIntl(children: ReactNode) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      {children}
    </NextIntlClientProvider>
  );
}

export function renderWithIntl(children: ReactNode) {
  return render(withIntl(children));
}

export function boardElement(snapshot: GameSnapshot, send: (type: string, payload?: unknown) => void, selectedCard: Card | null = null, setSelectedCard = vi.fn()) {
  return withIntl(
    <Board
      snapshot={snapshot}
      send={send}
      onLeave={vi.fn()}
      selectedCard={selectedCard}
      setSelectedCard={setSelectedCard}
      rulesOpen={false}
      onOpenRules={vi.fn()}
    />
  );
}

export function renderBoard(snapshot: GameSnapshot, send = vi.fn()) {
  useRoomStore.setState({ snapshot });
  return { send, ...render(boardElement(snapshot, send)) };
}
