import { useState } from "react";
import { fireEvent, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToolsMenu, type ConnectionStatus } from "../src/components/ToolsMenu";
import { renderWithIntl } from "./game-fixtures";

function Header({ status = "connected" }: { status?: ConnectionStatus }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ToolsMenu open={open} onOpenChange={setOpen} status={status} />
      <div className="room-toolbar"><button type="button">Audio</button></div>
      <button type="button">Table</button>
    </>
  );
}

describe("tools menu", () => {
  const toggle = () => screen.getByRole("button", { name: "Menu" });

  it("stays open while its tools are used and closes on a tap elsewhere", () => {
    renderWithIntl(<Header />);
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle());
    fireEvent.click(screen.getByRole("button", { name: "Audio" }));
    expect(toggle()).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "Table" }));
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
  });

  it("closes on Escape and gives the focus back to its button", () => {
    renderWithIntl(<Header />);
    fireEvent.click(toggle());
    fireEvent.keyDown(document.body, { key: "Escape" });
    expect(toggle()).toHaveAttribute("aria-expanded", "false");
    expect(toggle()).toHaveFocus();
  });

  it("names the connection only when it needs attention", () => {
    const { unmount } = renderWithIntl(<Header />);
    expect(screen.getByRole("status")).toBeEmptyDOMElement();
    unmount();
    renderWithIntl(<Header status="closed" />);
    expect(screen.getByRole("status")).toHaveTextContent("disconnected");
  });
});
