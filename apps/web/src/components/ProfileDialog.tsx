"use client";

import { FormEvent, useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { AVATARS } from "@congcard/shared/protocol";
import { AvatarGrid } from "./AvatarGrid";

type AvatarId = (typeof AVATARS)[number];

interface ProfileDialogProps {
  nickname: string;
  avatarId: AvatarId;
  onSave: (nickname: string, avatarId: AvatarId) => void;
  onClose: () => void;
}

/** Lets a player or viewer rename themselves and change avatar without leaving the room. */
export function ProfileDialog({ nickname, avatarId, onSave, onClose }: ProfileDialogProps) {
  const t = useTranslations();
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const id = useId();
  const [draftName, setDraftName] = useState(nickname);
  const [draftAvatar, setDraftAvatar] = useState<AvatarId>(avatarId);

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const clean = draftName.trim();
    if (!clean) return;
    onSave(clean, draftAvatar);
  }

  return (
    <dialog
      ref={ref}
      className="home-dialog profile-dialog panel"
      aria-labelledby={`${id}-title`}
      onClose={onClose}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <form onSubmit={submit} className="grid gap-4 p-5">
        <h2 id={`${id}-title`} className="display">{t("room.profileTitle")}</h2>
        <label className="grid gap-2">
          <span className="text-sm font-bold text-[var(--muted)]">{t("landing.nickname")}</span>
          <input
            ref={inputRef}
            className="field"
            value={draftName}
            onChange={(event) => setDraftName(event.target.value)}
            maxLength={20}
            placeholder={t("landing.nicknamePlaceholder")}
          />
        </label>
        <div className="grid gap-2">
          <span className="text-sm font-bold text-[var(--muted)]">{t("landing.avatar")}</span>
          <AvatarGrid value={draftAvatar} onChange={setDraftAvatar} />
        </div>
        <div className="home-dialog-actions">
          <button type="button" className="button secondary" onClick={onClose}>
            {t("common.cancel")}
          </button>
          <button type="submit" className="button" disabled={!draftName.trim()}>
            {t("room.saveProfile")}
          </button>
        </div>
      </form>
    </dialog>
  );
}
