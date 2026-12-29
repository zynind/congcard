"use client";

import { FormEvent, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowRight, Crown, LoaderCircle, Plus, Users } from "lucide-react";
import { useTranslations } from "next-intl";
import { AVATARS } from "@congcard/shared/protocol";
import "@/styles/landing.css";
import { createRoom, resolveRoom } from "@/lib/api";
import { asset } from "@/lib/asset";
import { afterFirstPaint } from "@/lib/idle";
import { formatRoomCodeInput } from "@/lib/roomCode";
import { safeGet, safeSet } from "@/lib/storage";
import { useGraphicsPreset } from "@/components/AnimationProvider";
import { AvatarGrid } from "@/components/AvatarGrid";
import { LanguageToggle } from "@/components/LanguageToggle";
import { NewReleaseNotice } from "@/components/NewReleaseNotice";

/** Start only after first paint. The still is also the first and last pose of the shot. */
function DeckPreview() {
  const { tier } = useGraphicsPreset();
  const [animate, setAnimate] = useState(false);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const network = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (tier === "low" || network?.saveData) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const stop = () => setAnimate(false);
    motion.addEventListener("change", stop);
    const cancel = afterFirstPaint(() => {
      if (!motion.matches && !document.hidden) setAnimate(true);
    });
    return () => {
      motion.removeEventListener("change", stop);
      cancel();
    };
  }, [tier]);

  return (
    <div className="landing-deck" aria-hidden="true">
      <img src={asset("/table/deck.webp")} width="1700" height="1280" alt="" fetchPriority="high" />
      {animate && tier === "high" ? (
        <video
          width="1020" height="768" muted playsInline autoPlay disablePictureInPicture
          src={asset("/table/deck.mp4")}
          onPlaying={() => setPlaying(true)}
          onEnded={() => setAnimate(false)}
          onError={() => setAnimate(false)}
          style={{ opacity: playing ? 1 : 0 }}
        />
      ) : null}
    </div>
  );
}

export default function HomePage() {
  const t = useTranslations();
  const router = useRouter();
  const [nickname, setNickname] = useState("Player");
  const [avatarId, setAvatarId] = useState<(typeof AVATARS)[number]>("sun");
  const [roomCode, setRoomCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const savedName = safeGet("congcard:nickname");
    const savedAvatar = safeGet("congcard:avatar");
    if (savedName) {
      setNickname(savedName);
    }

    if (savedAvatar && AVATARS.includes(savedAvatar as (typeof AVATARS)[number])) {
      setAvatarId(savedAvatar as (typeof AVATARS)[number]);
    }
    // Every way on from here leads into a room, so its code loads as soon as this page is idle.
    return afterFirstPaint(() => {
      import("@/components/RoomClient").catch(() => undefined);
      import("@/components/RoomTexts").catch(() => undefined);
    });
  }, []);

  async function submitCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await withProfile(async () => {
      const room = await createRoom();
      router.push(`/room/${room.code}`);
    });
  }

  async function submitJoin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await withProfile(async () => {
      const room = await resolveRoom(roomCode);
      router.push(`/room/${room.code}`);
    });
  }

  async function withProfile(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      safeSet("congcard:nickname", nickname.trim() || "Player");
      safeSet("congcard:avatar", avatarId);
      try {
        window.sessionStorage.setItem("congcard:profile-confirmed", "1");
      } catch {
        // ignore storage errors
      }
      await action();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : t("common.actionFailed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="landing-shell">
      <div className="app-shell">
        <header className="landing-nav">
          <div className="player-limit"><Users size={17} aria-hidden="true" />{t("landing.players")}</div>
          <LanguageToggle />
        </header>
        <NewReleaseNotice />

        <section className="landing-stage">
          <div className="landing-copy">
            <DeckPreview />
            <div className="landing-crest" aria-hidden="true"><Crown strokeWidth={1.25} /></div>
            <h1 className="landing-title">{t("common.appName")}</h1>
          </div>

          <section className="landing-profile" aria-labelledby="profile-heading">
            <h2 id="profile-heading" className="landing-form-heading">{t("landing.profile")}</h2>
            <div className="grid gap-4">
              <label className="grid gap-2">
                <span className="text-sm font-bold text-[var(--text-soft)]">{t("landing.nickname")}</span>
                <input
                  className="field"
                  maxLength={20}
                  value={nickname}
                  onChange={(event) => setNickname(event.target.value)}
                  autoComplete="nickname"
                />
              </label>

              <div className="grid gap-2">
                <span className="text-sm font-bold text-[var(--text-soft)]">{t("landing.avatar")}</span>
                <AvatarGrid value={avatarId} onChange={setAvatarId} />
              </div>

              <form onSubmit={submitCreate}>
                <button className="button flex w-full items-center justify-center gap-2" disabled={busy || !nickname.trim()}>
                  {busy ? <LoaderCircle className="animate-spin" size={18} aria-hidden="true" /> : <Plus size={19} aria-hidden="true" />}
                  {t("landing.create")}
                </button>
              </form>

              <div className="flex items-center gap-3 text-xs font-black uppercase tracking-[0.14em] text-[var(--text-faint)]">
                <span className="h-px flex-1 bg-[var(--border-soft)]" />
                {t("landing.or")}
                <span className="h-px flex-1 bg-[var(--border-soft)]" />
              </div>

              <form className="landing-action-grid" onSubmit={submitJoin}>
                <label className="sr-only" htmlFor="room-code">{t("landing.roomCode")}</label>
                <input
                  id="room-code"
                  className="field uppercase"
                  maxLength={6}
                  value={roomCode}
                  onChange={(event) => setRoomCode(formatRoomCodeInput(event.target.value))}
                  placeholder={t("landing.roomCode")}
                  inputMode="text"
                  autoComplete="off"
                />
                <button
                  className="button secondary flex items-center justify-center gap-2"
                  disabled={busy || roomCode.trim().length < 6 || !nickname.trim()}
                >
                  {t("landing.join")}
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
              </form>

              {error ? <p className="landing-error" role="alert">{error}</p> : null}
            </div>
          </section>
        </section>
      </div>
    </main>
  );
}
