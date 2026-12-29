"use client";

import { Menu, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";

export type ConnectionStatus = "idle" | "connecting" | "reconnecting" | "connected" | "closed";

interface ToolsMenuProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: ConnectionStatus;
}

/**
 * The button that shows the header tools and the table tools on a phone. During a game they would
 * take the height that the table and the cards need. `phone-play.css` hides this button on larger screens.
 */
export function ToolsMenu({ open, onOpenChange, status }: ToolsMenuProps) {
  const t = useTranslations();
  const button = useRef<HTMLButtonElement | null>(null);
  const change = useRef(onOpenChange);
  change.current = onOpenChange;

  useEffect(() => {
    if (!open) return undefined;

    // A table tool opens its own panel in the same place, so a tap on one closes the menu as well.
    function onClick(event: MouseEvent) {
      const target = event.target as Element;
      if (!target.closest(".room-toolbar, .play-menu")) change.current(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      change.current(false);
      button.current?.focus();
    }

    document.addEventListener("click", onClick);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="play-menu">
      <span className="play-menu-status" role="status">
        {status === "connected" ? null : t(`room.status.${status}`)}
      </span>
      <button
        ref={button}
        type="button"
        className="play-menu-toggle"
        aria-label={t("room.menu")}
        aria-expanded={open}
        aria-controls="room-tools"
        onClick={() => onOpenChange(!open)}
      >
        {open ? <X size={20} aria-hidden="true" /> : <Menu size={20} aria-hidden="true" />}
        <span className="play-menu-dot" data-status={status} aria-hidden="true" />
      </button>
    </div>
  );
}
