import { screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AnimationProvider } from "../src/components/AnimationProvider";
import { RoundEndOverlay } from "../src/components/RoundEndOverlay";
import { gameSnapshot, renderWithIntl } from "./game-fixtures";

// Own file: framer-motion reads the media query once per module instance.
beforeEach(() => {
  window.localStorage.setItem("congcard:graphics-tier", "high");
  vi.spyOn(window, "matchMedia").mockImplementation((query) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener() {},
    removeListener() {},
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent: () => false
  }));
});
afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
});

it("renders no confetti when the player prefers reduced motion", () => {
  renderWithIntl(
    <AnimationProvider>
      <RoundEndOverlay snapshot={gameSnapshot({ phase: "roundEnd", roundWinnerId: "Budi" })} send={vi.fn()} onLeave={vi.fn()} />
    </AnimationProvider>
  );

  expect(screen.getByRole("heading", { name: "Budi wins!" })).toBeInTheDocument();
  expect(screen.queryByTestId("confetti")).not.toBeInTheDocument();
});
