"use client";

import { useEffect, useRef, useState } from "react";
import { LayoutGrid, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { AVATARS } from "@congcard/shared/protocol";
import { safeGet, safeSet } from "@/lib/storage";
import "@/styles/avatars.css";
import { Avatar } from "./Avatar";

type AvatarId = (typeof AVATARS)[number];

interface AvatarGridProps {
  value: AvatarId;
  onChange: (avatar: AvatarId) => void;
}

function shuffleChoices() {
  const saved = safeGet("congcard:avatar");
  const selected = AVATARS.find((id) => id === saved) ?? AVATARS[0];
  const choices = AVATARS.filter((id) => id !== selected);
  for (let i = choices.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [choices[i], choices[j]] = [choices[j]!, choices[i]!];
  }
  return [selected, ...choices];
}

export function AvatarGrid({ value, onChange }: AvatarGridProps) {
  const t = useTranslations();
  const dialog = useRef<HTMLDialogElement>(null);
  const [choices, setChoices] = useState<readonly AvatarId[]>(AVATARS);

  // The static export and first client render must agree. Shuffle once after hydration.
  useEffect(() => setChoices(shuffleChoices()), []);

  function choose(id: AvatarId) {
    if (choices.indexOf(id) >= 5) {
      setChoices([id, ...choices.filter((other) => other !== id)]);
    }
    safeSet("congcard:avatar", id);
    onChange(id);
    dialog.current?.close();
  }

  function option(avatar: AvatarId) {
    return (
      <button
        key={avatar}
        type="button"
        title={t(`avatars.${avatar}`)}
        aria-label={t(`avatars.${avatar}`)}
        aria-pressed={value === avatar}
        className="avatar-choice"
        onClick={() => choose(avatar)}
      >
        <Avatar avatarId={avatar} size={52} className="h-full w-full" />
      </button>
    );
  }

  return (
    <>
      <div className="avatar-preview">
        {choices.slice(0, 5).map(option)}
        <button type="button" className="avatar-more" aria-haspopup="dialog"
          aria-label={t("landing.allAvatars", { count: choices.length })}
          onClick={() => dialog.current?.showModal()}>
          <LayoutGrid size={18} aria-hidden="true" />
          {choices.length}
        </button>
      </div>
      <dialog className="avatar-picker" ref={dialog} aria-label={t("landing.avatar")}>
        <header>
          <h2>{t("landing.avatar")}</h2>
          <button type="button" className="icon-control" onClick={() => dialog.current?.close()} aria-label={t("common.close")}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        <div className="avatar-catalog thin-scroll">{choices.map(option)}</div>
      </dialog>
    </>
  );
}
