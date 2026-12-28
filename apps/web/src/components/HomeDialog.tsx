"use client";

import { useEffect, useId, useRef } from "react";
import { useTranslations } from "next-intl";

interface HomeDialogProps {
  code: string;
  onStay: () => void;
  onLeave: () => void;
}

/** Asks before the logo takes a player out of a running game. */
export function HomeDialog({ code, onStay, onLeave }: HomeDialogProps) {
  const t = useTranslations("room");
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
  }, []);

  return (
    <dialog
      ref={ref}
      className="home-dialog panel"
      aria-labelledby={`${id}-title`}
      aria-describedby={`${id}-body`}
      onClose={onStay}
      onClick={(event) => {
        if (event.target === event.currentTarget) onStay();
      }}
    >
      <div>
        <h2 id={`${id}-title`} className="display">{t("homeTitle")}</h2>
        <p id={`${id}-body`}>{t("homeBody", { code })}</p>
        <div className="home-dialog-actions">
          <button type="button" className="button secondary" onClick={onLeave}>{t("homeLeave")}</button>
          <button type="button" className="button" autoFocus onClick={onStay}>{t("homeStay")}</button>
        </div>
      </div>
    </dialog>
  );
}
