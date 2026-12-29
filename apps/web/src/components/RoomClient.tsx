"use client";

import { FormEvent, Suspense, useCallback, useEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import { AnimatePresence, m as motion } from "framer-motion";
import { useTranslations } from "next-intl";
import { Client, Room } from "@colyseus/sdk";
import type { Card, ChaosSelectableCard, ChatMessage, Color, EmoteMessage, GameSnapshot, GameSnapshotDelta, ParticipantRole, RoomSettings } from "@congcard/shared/protocol";
import { AVATARS, getChaosSpecialSpawnMode, getChaosSpecialSpawnPercent, supportsTeams, TEAM_PLAYER_COUNT } from "@congcard/shared/protocol";
import {
  Accessibility,
  ArrowLeft,
  BookOpen,
  GalleryVerticalEnd,
  House,
  LogOut,
  Pause,
  Play,
  Bot,
  Check,
  Copy,
  Crown,
  Eye,
  Gamepad2,
  Link2,
  List,
  Loader2,
  MessageCircle,
  Monitor,
  PanelRightClose,
  PanelRightOpen,
  RotateCw,
  Settings2,
  SmilePlus,
  Sparkles,
  Trophy,
  UserPen,
  X
} from "lucide-react";
import { anchorRef } from "@/lib/anchors";
import { ApiError, resolveRoom } from "@/lib/api";
import { asset } from "@/lib/asset";
import { Avatar } from "./Avatar";
import { AvatarGrid } from "./AvatarGrid";
import { GAME_SERVER_URL } from "@/lib/config";
import { DEFAULT_SLIDE, useListSlide } from "@/lib/listSlide";
import { LOG_ICON, translateLog, type Translate } from "@/lib/log";
import { batchCardGroups } from "@/lib/batch";
import { afterFirstPaint } from "@/lib/idle";
import { reloadForMissingPart } from "@/lib/release";
import { arePartners, cardText, isEffectBlocking, isSelfColorHunt, jumpInCardInHand, needsColor, playableCardInHand } from "@/lib/rules";
import { isShortcutWindowOpen, resolveGameShortcut, shortcutKey, shouldIgnoreShortcut } from "@/lib/shortcuts";
import { clearRoomSession, reconnectStorageKey, resumeStorageKey } from "@/lib/session";
import { pointerSetting, setPointerSetting, watchPointerDevice, type PointerSetting } from "@/lib/pointerDevice";
import { safeGet, safeRemove, safeSet, safeStorage } from "@/lib/storage";
import { selectBoardSnapshot, useRoomStore } from "@/lib/store";
import { useNowAt, useSecondsLeft } from "@/lib/useNow";
import { ChallengeModal } from "./ChallengeModal";
import { CardView } from "./CardView";
import { ColorPicker } from "./ColorPicker";
import { HandSwapPanel } from "./HandSwapPanel";
import { LanguageToggle } from "./LanguageToggle";
import { ModeDeck, modeTitle } from "./ModeDeck";
import { MusicLayer } from "./MusicLayer";
import { NewReleaseNotice } from "./NewReleaseNotice";
import { AudioControls } from "./AudioControls";
import { GraphicsToggle } from "./GraphicsToggle";
import { LagMonitor } from "./LagMonitor";
import { ProfileDialog } from "./ProfileDialog";
import { RoundChat } from "./RoundChat";
import { preloadTable3d, TableScene } from "./TableScene";
import { TurnBanner } from "./TurnBanner";
import { ToolsMenu, type ConnectionStatus } from "./ToolsMenu";
import { TurnAlertLayer } from "./TurnAlertLayer";
import { NotifyToggle } from "./NotifyToggle";
import { UnoButton } from "./UnoButton";
import { useGraphicsPreset } from "./AnimationProvider";
import type { BatchShortcutCommand } from "./BatchSelector";
import { PingBadge } from "./PingBadge";
import { ReactionAnnouncer, ReactionBubble, ReactionMenu, useReactionSender, type ReactionSender } from "./ReactionMenu";
import { TeamBadge, TEAMS, teamLetter } from "./TeamBadge";
import { unlockSound } from "@/lib/sound";

const loadGameParts: (() => Promise<unknown>)[] = [];

/**
 * A part of the game that the lobby does not show. The lobby loads it early, so a game starts at once, and still
 * starts after a release has removed the files of this version. Both must use the same import(): the bundler gives
 * each one its own files.
 */
function gamePart<Props>(load: () => Promise<ComponentType<Props>>): ComponentType<Props> {
  loadGameParts.push(load);
  return dynamic(() => load().then((part) => ({ default: part }), reloadForMissingPart));
}

function preloadGame(): void {
  // A part that is missing now is reported when it is needed.
  for (const load of loadGameParts) load().catch(() => undefined);
}

const CardsModal = gamePart(() => import("./CardsModal").then((m) => m.CardsModal));
const HomeDialog = gamePart(() => import("./HomeDialog").then((m) => m.HomeDialog));
const RulesModal = gamePart(() => import("./RulesModal").then((m) => m.RulesModal));
const RoundDealBoard = gamePart(() => import("./RoundDealBoard").then((m) => m.RoundDealBoard));
const RoundEndOverlay = gamePart(() => import("./RoundEndOverlay").then((m) => m.RoundEndOverlay));
const FlipTransitionLayer = gamePart(() => import("./FlipTransitionLayer").then((m) => m.FlipTransitionLayer));
const FlightLayer = gamePart(() => import("./FlightLayer").then((m) => m.FlightLayer));
const GameEventOverlay = gamePart(() => import("./GameEventOverlay").then((m) => m.GameEventOverlay));
const Hand = gamePart(() => import("./Hand").then((m) => m.Hand));
const RoundTable = gamePart(() => import("./RoundTable").then((m) => m.RoundTable));

const CLOSE_CONSENTED = 4000;
const CLOSE_SERVER_SHUTDOWN = 4001;
const MAX_RECONNECT_ATTEMPTS = 15;
const RECONNECT_DELAYS_MS = [700, 1100, 1600, 2200, 3000, 4000] as const;

interface RoomClientProps {
  code: string;
}


export function RoomClient({ code }: RoomClientProps) {
  const t = useTranslations();
  // For messages from the connection: a new language must not open it again.
  const tRef = useRef(t);
  const router = useRouter();
  const roomRef = useRef<Room | null>(null);
  const connectingRef = useRef(false);
  const goneRef = useRef(false);
  const wasConnectedRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const serverRestartRef = useRef(false);
  const connectRef = useRef<(isRetry?: boolean) => Promise<void>>(async () => {});
  const pingIntervalRef = useRef<number | null>(null);
  const pingSamplesRef = useRef<number[]>([]);
  // Subscribe by selector: the bare hook re-renders this root (and the whole
  // page tree under it) on every store change, including toast-event churn.
  const snapshot = useRoomStore(selectBoardSnapshot);
  const setSnapshot = useRoomStore((state) => state.setSnapshot);
  const applyDelta = useRoomStore((state) => state.applyDelta);
  const setError = useRoomStore((state) => state.setError);
  const showReaction = useRoomStore((state) => state.showReaction);
  const addChat = useRoomStore((state) => state.addChat);
  const noteRoundTrip = useRoomStore((state) => state.noteRoundTrip);
  const reset = useRoomStore((state) => state.reset);
  const [status, setStatus] = useState<ConnectionStatus>("idle");
  // nickname is only set once confirmed (saved profile or submitted form);
  // draftNickname holds form input so typing does not auto-join the room.
  const [nickname, setNickname] = useState("");
  const [draftNickname, setDraftNickname] = useState("");
  const [avatarId, setAvatarId] = useState<(typeof AVATARS)[number]>("sun");
  const [profileReady, setProfileReady] = useState(false);
  const [selectedCard, setSelectedCard] = useState<Card | null>(null);
  const [showRules, setShowRules] = useState(false);
  const [showCards, setShowCards] = useState(false);
  const [showProfile, setShowProfile] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const [askHome, setAskHome] = useState(false);

  useEffect(() => {
    goneRef.current = false;
    const savedName = safeGet("congcard:nickname")?.trim() ?? "";
    const savedAvatar = safeGet("congcard:avatar");
    const hasRoomSession = Boolean(safeGet(reconnectStorageKey(code)) || safeGet(resumeStorageKey(code)));
    let confirmedInTab = false;
    try {
      confirmedInTab = window.sessionStorage.getItem("congcard:profile-confirmed") === "1";
    } catch {
      // sessionStorage may be unavailable in restricted contexts
    }
    const needsInviteProfile = !savedName || (savedName === "Player" && !hasRoomSession && !confirmedInTab);
    setNickname(needsInviteProfile ? "" : savedName);
    if (savedAvatar && AVATARS.includes(savedAvatar as (typeof AVATARS)[number])) {
      setAvatarId(savedAvatar as (typeof AVATARS)[number]);
    }
    setProfileReady(true);

    return () => {
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (pingIntervalRef.current) {
        window.clearInterval(pingIntervalRef.current);
        pingIntervalRef.current = null;
      }
      goneRef.current = true;
      roomRef.current?.leave();
      reset();
    };
  }, [code, reset]);

  useEffect(() => {
    tRef.current = t;
  }, [t]);

  useEffect(watchPointerDevice, []);

  useEffect(() => {
    const unlock = () => unlockSound();
    window.addEventListener("pointerdown", unlock, { once: true });
    window.addEventListener("keydown", unlock, { once: true });

    return () => {
      window.removeEventListener("pointerdown", unlock);
      window.removeEventListener("keydown", unlock);
    };
  }, []);

  useEffect(() => {
    const self = snapshot?.players.find((player) => player.id === snapshot.self?.id);
    if (snapshot?.phase !== "lobby" || !snapshot.settings.keyboardShortcutsEnabled || self?.away) {
      return undefined;
    }

    function onKeyDown(event: KeyboardEvent) {
      if (shouldIgnoreShortcut(event)) return;
      const key = shortcutKey(event);
      if (key === "r" && !showRules) {
        event.preventDefault();
        setShowRules(true);
      } else if (key === "c" && !showCards) {
        event.preventDefault();
        setShowCards(true);
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [showRules, showCards, snapshot]);

  const clearReconnectTimer = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (goneRef.current || reconnectAttemptsRef.current >= MAX_RECONNECT_ATTEMPTS) {
      setStatus("closed");
      return false;
    }
    const attempt = reconnectAttemptsRef.current;
    const delay = RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)]!;
    reconnectAttemptsRef.current = attempt + 1;
    clearReconnectTimer();
    setStatus("reconnecting");
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      void connectRef.current(true);
    }, delay);
    return true;
  }, [clearReconnectTimer]);

  const connect = useCallback(async (isRetry = false) => {
    if (!nickname.trim() || connectingRef.current || roomRef.current) {
      return;
    }

    clearReconnectTimer();
    connectingRef.current = true;
    setStatus(isRetry ? "reconnecting" : "connecting");
    if (!isRetry) {
      setError("");
    }

    try {
      const client = new Client(GAME_SERVER_URL);
      const reconnectKey = reconnectStorageKey(code);
      const resumeKey = resumeStorageKey(code);
      const token = safeGet(reconnectKey);
      const resumeToken = safeGet(resumeKey) ?? undefined;
      let room: Room | null = null;

      if (token) {
        try {
          room = await client.reconnect(token);
        } catch {
          safeRemove(reconnectKey);
        }
      }

      if (!room) {
        const lookup = await resolveRoom(code);
        room = await client.joinById(lookup.roomId, {
          nickname: nickname.trim(),
          avatarId,
          resumeToken,
          supportsDelta: true
        });
      }

      if (goneRef.current) {
        // The player went home while the connection was opening.
        room.leave();
        return;
      }
      roomRef.current = room;
      wasConnectedRef.current = true;
      reconnectAttemptsRef.current = 0;
      serverRestartRef.current = false;
      setStatus("connected");
      setError("");
      safeSet("congcard:nickname", nickname.trim());
      safeSet("congcard:avatar", avatarId);
      if (room.reconnectionToken) {
        safeSet(reconnectKey, room.reconnectionToken);
      }

      room.onMessage("state", (nextSnapshot: GameSnapshot) => {
        if (nextSnapshot.self?.resumeToken) {
          safeSet(resumeKey, nextSnapshot.self.resumeToken);
        }
        setSnapshot(nextSnapshot);
      });
      room.onMessage("state.delta", (delta: GameSnapshotDelta) => {
        if (delta.self && delta.self.resumeToken) {
          safeSet(resumeKey, delta.self.resumeToken);
        }
        if (!applyDelta(delta)) {
          room.send("room.resync");
        }
      });
      room.onMessage("error", (payload: { code?: string; message?: string }) => {
        setError(payload.message ?? tRef.current("common.actionFailed"), payload.code);
      });
      room.onMessage("chat.emote", (message: EmoteMessage) => showReaction(message));
      room.onMessage("chat.message", (message: ChatMessage) => addChat(message));

      // Report the median of the last few probes: a probe that queues behind a
      // snapshot burst reads hundreds of ms on a healthy link, and the server
      // schedules everyone's animations from these reports.
      pingSamplesRef.current = [];
      const pingInterval = window.setInterval(() => {
        if (!roomRef.current) {
          return;
        }
        room.ping((ms: number) => {
          noteRoundTrip(ms);
          const samples = pingSamplesRef.current;
          samples.push(ms);
          if (samples.length > 3) {
            samples.shift();
          }
          const median = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
          room.send("room.ping", { ping: median });
        });
      }, 1000);
      pingIntervalRef.current = pingInterval;

      room.onLeave((leaveCode?: number) => {
        if (pingIntervalRef.current) {
          window.clearInterval(pingIntervalRef.current);
          pingIntervalRef.current = null;
        }
        roomRef.current = null;
        if (goneRef.current || leaveCode === CLOSE_CONSENTED) {
          setStatus("closed");
          return;
        }
        if (leaveCode === CLOSE_SERVER_SHUTDOWN) {
          safeRemove(reconnectKey);
          serverRestartRef.current = true;
        }
        scheduleReconnect();
      });
    } catch (caught) {
      const notFound = caught instanceof ApiError && caught.status === 404;
      if (isRetry && (!notFound || (serverRestartRef.current && reconnectAttemptsRef.current < 5))) {
        if (!scheduleReconnect()) {
          setError(caught instanceof Error ? caught.message : tRef.current("landing.connectionFailed"));
        }
      } else {
        setError(caught instanceof Error ? caught.message : tRef.current("landing.connectionFailed"));
        setStatus("closed");
      }
    } finally {
      connectingRef.current = false;
    }
  }, [addChat, applyDelta, avatarId, clearReconnectTimer, code, nickname, noteRoundTrip, scheduleReconnect, setError, setSnapshot, showReaction]);

  connectRef.current = connect;

  useEffect(() => {
    const onOnline = () => {
      if (!goneRef.current && !roomRef.current && reconnectTimerRef.current !== null) {
        clearReconnectTimer();
        void connectRef.current(true);
      }
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [clearReconnectTimer]);

  useEffect(() => {
    if (profileReady && nickname.trim()) {
      void connect();
    }
  }, [connect, nickname, profileReady]);

  function submitProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = draftNickname.trim();
    if (name) {
      try {
        window.sessionStorage.setItem("congcard:profile-confirmed", "1");
      } catch {
        // ignore storage errors
      }
      setNickname(name);
    }
  }

  function saveProfile(nextName: string, nextAvatar: (typeof AVATARS)[number]) {
    const clean = nextName.trim();
    if (!clean) return;
    setNickname(clean);
    setAvatarId(nextAvatar);
    safeSet("congcard:nickname", clean);
    safeSet("congcard:avatar", nextAvatar);
    try {
      window.sessionStorage.setItem("congcard:profile-confirmed", "1");
    } catch {
      // ignore storage errors
    }
    send("room.updateProfile", { nickname: clean, avatarId: nextAvatar });
    setShowProfile(false);
  }

  function send(type: string, payload?: unknown) {
    unlockSound();
    setError("");
    roomRef.current?.send(type, payload);
  }

  /** The way home from the logo. The resume token stays, so whoever opens the room again gets the seat back. */
  function goHome() {
    goneRef.current = true;
    clearReconnectTimer();
    safeRemove(reconnectStorageKey(code));
    roomRef.current?.leave();
    roomRef.current = null;
    router.push("/");
  }

  function leaveToHome() {
    // Drop room session tokens so a later visit starts a fresh join.
    goneRef.current = true;
    clearReconnectTimer();
    clearRoomSession(safeStorage, code);
    roomRef.current?.leave();
    roomRef.current = null;
    router.push("/");
  }

  function leaveAndForget() {
    // Full session reset for the header leave button.
    goneRef.current = true;
    clearReconnectTimer();
    clearRoomSession(safeStorage, code);
    safeRemove("congcard:nickname");
    safeRemove("congcard:avatar");
    roomRef.current?.leave();
    roomRef.current = null;
    reset();
    router.push("/");
  }

  function retryConnect() {
    reconnectAttemptsRef.current = 0;
    void connect(true);
  }

  if (!profileReady) {
    return null;
  }

  if (!nickname.trim()) {
    return (
      <main className="app-shell invite-shell grid place-items-center">
        <motion.form
          initial={{ opacity: 0, y: 20 }}
          animate={{ opacity: 1, y: 0 }}
          className="panel invite-profile grid w-full max-w-md gap-4 p-5"
          onSubmit={submitProfile}
        >
          <div className="flex items-center gap-3">
            <img src={asset("/icon.svg")} width={46} height={46} alt={t("common.appName")} />
            <div>
              <p className="section-label">{t("room.title", { code })}</p>
              <h1>{t("landing.profile")}</h1>
            </div>
          </div>
          <input
            className="field"
            aria-label={t("landing.nickname")}
            value={draftNickname}
            onChange={(event) => setDraftNickname(event.target.value)}
            maxLength={20}
            autoFocus
            placeholder={t("landing.nicknamePlaceholder")}
          />
          <AvatarGrid value={avatarId} onChange={setAvatarId} />
          <div className="invite-actions">
            <button className="button" disabled={!draftNickname.trim() || status === "connecting"}>
              {t("room.join")}
            </button>
            <button type="button" className="invite-home" onClick={goHome}>
              <House size={16} aria-hidden="true" />
              {t("room.ownRoom")}
            </button>
          </div>
        </motion.form>
      </main>
    );
  }

  const selfPlayer = snapshot?.players.find((player) => player.id === snapshot.self?.id);
  const selfViewer = snapshot?.viewers.find((viewer) => viewer.id === snapshot.self?.id);
  const currentNickname = selfPlayer?.nickname ?? selfViewer?.nickname ?? nickname;
  const rawAvatar = selfPlayer?.avatarId ?? selfViewer?.avatarId ?? avatarId;
  const currentAvatar = AVATARS.includes(rawAvatar as (typeof AVATARS)[number])
    ? (rawAvatar as (typeof AVATARS)[number])
    : avatarId;

  const inGame = Boolean(snapshot && snapshot.phase !== "lobby");
  // A game goes on without its player, so a stray tap on the logo asks first.
  const asksBeforeHome = inGame && snapshot?.phase !== "gameEnd" && snapshot?.self?.role === "player";
  const requestHome = () => {
    setToolsOpen(false);
    if (asksBeforeHome) setAskHome(true);
    else goHome();
  };
  const inFlipGame = inGame && snapshot?.settings.modeId === "flip";

  return (
    <main
      className={`app-shell py-3 md:py-5 ${inFlipGame ? `flip-${snapshot?.flipSide ?? "light"}` : ""}`}
      data-tools={inGame ? (toolsOpen ? "open" : "closed") : undefined}
    >
      <MusicLayer snapshot={snapshot} />
      {inFlipGame && snapshot ? (
        <Suspense fallback={null}><FlipTransitionLayer snapshot={snapshot} /></Suspense>
      ) : null}
      <header className={`room-header mb-3 ${inGame ? "is-playing" : ""}`}>
        <div className="room-title-row">
          <img src={asset("/icon.svg")} alt="" className="h-11 w-11" />
          <div className="min-w-0">
            <p className="display text-sm font-black uppercase tracking-[0.18em] text-[var(--gold)]">
              <span className="home-label">
                <House size={13} strokeWidth={2.6} aria-hidden="true" />
                {t("common.appName")}
              </span>
            </p>
            <h1 className="display text-2xl font-black leading-tight">{t("room.title", { code })}</h1>
          </div>
          <button
            type="button"
            className="room-home"
            aria-label={t("room.home")}
            title={t("room.home")}
            onClick={requestHome}
          />
        </div>
        {inGame ? <ToolsMenu open={toolsOpen} onOpenChange={setToolsOpen} status={status} /> : null}
        <div id="room-tools" className="room-toolbar">
          <span
            className={`toolbar-pill ${
              status === "closed" ? "text-red-300" : status === "reconnecting" ? "text-[var(--gold)]" : ""
            }`}
          >
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${
                status === "connected"
                  ? "bg-green-400"
                  : status === "connecting" || status === "reconnecting"
                    ? "animate-pulse bg-[var(--gold)]"
                    : "bg-red-400"
              }`}
            />
            {t(`room.status.${status}`)}
            {status === "connected" ? <PingBadge ping={selfPlayer?.ping ?? 0} playerId={selfPlayer?.id} self /> : null}
          </span>
          {status === "closed" && wasConnectedRef.current ? (
            <button
              type="button"
              className="toolbar-pill border-[var(--gold)]/60 font-bold text-[var(--gold)] transition-colors hover:border-[var(--gold)]"
              onClick={retryConnect}
              title={t("room.reconnect")}
            >
              <RotateCw size={15} aria-hidden="true" />
              <span className="tool-caption">{t("room.reconnect")}</span>
            </button>
          ) : null}
          {selfPlayer ? (
            <button
              type="button"
              className={`toolbar-pill font-bold transition-colors ${
                selfPlayer.away
                  ? "border-[var(--gold)] bg-[var(--gold)] text-black"
                  : "border-[var(--line)] text-[var(--text)] hover:border-[var(--gold)]"
              }`}
              title={selfPlayer.away ? t("room.return") : t("room.away")}
              onClick={() => {
                send("room.setAway", { away: !selfPlayer.away });
                setToolsOpen(false);
              }}
            >
              {selfPlayer.away ? <Play size={16} aria-hidden="true" /> : <Pause size={16} aria-hidden="true" />}
              <span className="tool-caption">{selfPlayer.away ? t("room.return") : t("room.away")}</span>
            </button>
          ) : null}
          {inGame ? (
            <button
              type="button"
              className="toolbar-pill text-[var(--text)] transition-colors hover:border-[var(--gold)]"
              title={t("room.profileTitle")}
              onClick={() => {
                setShowProfile(true);
                setToolsOpen(false);
              }}
            >
              <UserPen size={16} aria-hidden="true" />
              <span className="tool-caption">{t("room.profile")}</span>
            </button>
          ) : null}
          {inGame ? <GraphicsToggle /> : null}
          <AudioControls />
          <NotifyToggle />
          <LanguageToggle />
          <button
            type="button"
            className="toolbar-pill text-[var(--text)] transition-colors hover:border-[var(--gold)]"
            onClick={() => {
              setShowRules(true);
              setToolsOpen(false);
            }}
            title={t("room.rules")}
            aria-keyshortcuts="R"
          >
            <BookOpen size={16} aria-hidden="true" />
            <span className="tool-caption">{t("room.rules")}</span>
          </button>
          <button
            type="button"
            className="toolbar-pill text-[var(--text)] transition-colors hover:border-[var(--gold)]"
            title={t("room.cards")}
            onClick={() => {
              setShowCards(true);
              setToolsOpen(false);
            }}
          >
            <GalleryVerticalEnd size={16} aria-hidden="true" />
            <span className="tool-caption">{t("room.cards")}</span>
          </button>
          {inGame ? (
            <button type="button" className="toolbar-pill menu-home text-[var(--text)]" onClick={requestHome}>
              <House size={16} aria-hidden="true" />
              <span className="tool-caption">{t("room.homeShort")}</span>
            </button>
          ) : null}
          <button
            type="button"
            className="toolbar-pill border-red-400/40 font-bold text-red-200 transition-colors hover:border-red-400 hover:text-red-100"
            onClick={leaveAndForget}
            title={t("room.leaveHint")}
          >
            <LogOut size={16} aria-hidden="true" />
            <span className="tool-caption">{t("room.leave")}</span>
          </button>
        </div>
      </header>

      <ErrorToast />
      <LagMonitor active={inGame} />

      {askHome ? (
        <Suspense fallback={null}>
          <HomeDialog code={code} onStay={() => setAskHome(false)} onLeave={goHome} />
        </Suspense>
      ) : null}
      {showProfile ? (
        <ProfileDialog
          nickname={currentNickname}
          avatarId={currentAvatar}
          onSave={saveProfile}
          onClose={() => setShowProfile(false)}
        />
      ) : null}
      {showRules ? (
        <Suspense fallback={null}>
          <RulesModal open={showRules} onClose={() => setShowRules(false)} settings={snapshot?.settings} />
        </Suspense>
      ) : null}
      {showCards ? (
        <Suspense fallback={null}>
          <CardsModal
            key={`${snapshot?.settings.modeId || "standard"}-${snapshot?.settings.deckBoxes ?? 1}`}
            open={showCards}
            onClose={() => setShowCards(false)}
            modeId={snapshot?.settings.modeId || "standard"}
            settings={snapshot?.settings}
          />
        </Suspense>
      ) : null}

      {!snapshot ? (
        <div className="panel grid min-h-[420px] place-items-center p-6 text-[var(--muted)]">{t("room.connecting")}</div>
      ) : snapshot.phase === "lobby" ? (
        <>
          <NewReleaseNotice />
          <Lobby snapshot={snapshot} code={code} send={send} onEditProfile={() => setShowProfile(true)} />
        </>
      ) : snapshot.phase === "dealing" ? (
        <Suspense fallback={null}><RoundDealBoard snapshot={snapshot} send={send} /></Suspense>
      ) : (
        <Board
          snapshot={snapshot}
          send={send}
          onLeave={leaveToHome}
          selectedCard={selectedCard}
          setSelectedCard={setSelectedCard}
          rulesOpen={showRules || askHome || showProfile}
          onOpenRules={() => setShowRules(true)}
        />
      )}
    </main>
  );
}

// Server error codes that have a friendlier, localized phrasing than the raw
// English message sent over the wire.
const ERROR_MESSAGE_KEYS: Record<string, string> = {
  not_your_turn: "errors.notYourTurn",
  invalid_card: "errors.invalidCard",
  card_not_found: "errors.cardNotFound",
  drawn_card_only: "errors.drawnCardOnly",
  already_drew: "errors.alreadyDrew",
  no_drawn_card: "errors.noDrawnCard",
  color_required: "errors.colorRequired",
  invalid_color: "errors.invalidColor",
  missing_color: "errors.missingColor",
  missing_discard: "errors.missingDiscard",
  cannot_call_one: "errors.cannotCallOne",
  catch_failed: "errors.catchFailed",
  pending_challenge: "errors.pendingChallenge",
  no_challenge: "errors.noChallenge",
  not_challenger: "errors.notChallenger",
  empty_deck: "errors.emptyDeck",
  not_host: "errors.notHost",
  room_full: "errors.roomFull",
  room_limit: "errors.roomLimit",
  room_not_found: "errors.roomNotFound",
  room_create_failed: "errors.roomCreateFailed",
  game_in_progress: "errors.gameInProgress",
  game_finished: "errors.gameFinished",
  not_playing: "errors.notPlaying",
  round_finished: "errors.roundFinished",
  players_not_ready: "errors.playersNotReady",
  not_enough_players: "errors.notEnoughPlayers",
  ready_locked: "errors.readyLocked",
  settings_locked: "errors.settingsLocked",
  invalid_kick: "errors.invalidKick",
  max_players_too_low: "errors.maxPlayersTooLow",
  deck_boxes_too_low: "errors.deckBoxesTooLow",
  one_call_pending: "errors.oneCallPending",
  chat_closed: "errors.chatClosed",
  one_window_active: "errors.oneWindowActive",
  player_not_found: "errors.playerNotFound",
  player_away: "errors.playerAway",
  player_disconnected: "errors.playerDisconnected",
  game_paused: "errors.gamePaused",
  batch_disabled: "errors.batchDisabled",
  invalid_batch: "errors.invalidBatch",
  batch_in_progress: "errors.batchInProgress",
  flip_in_progress: "errors.flipInProgress",
  not_dealer: "errors.notDealer",
  deal_unavailable: "errors.dealUnavailable",
  shuffle_unavailable: "errors.shuffleUnavailable",
  hand_ready: "errors.handReady",
  not_dealing: "errors.notDealing",
  round_setup_active: "errors.roundSetupActive",
  draw_in_progress: "errors.drawInProgress",
  color_draw_unavailable: "errors.colorDrawUnavailable",
  chaos_pending: "errors.chaosPending",
  nuke_blocked_card: "errors.nukeBlockedCard",
  no_chaos_choice: "errors.noChaosChoice",
  no_chaos_card_choice: "errors.noChaosChoice",
  not_chaos_chooser: "errors.notChaosChooser",
  invalid_chaos_target: "errors.invalidChaosTarget",
  invalid_chaos_card: "errors.invalidChaosCard",
  inactive_chaos_card: "errors.inactiveChaosCard",
  hand_swap_pending: "errors.handSwapPending",
  no_hand_swap_choice: "errors.noHandSwapChoice",
  not_hand_swap_chooser: "errors.notHandSwapChooser",
  invalid_hand_swap_target: "errors.invalidHandSwapTarget",
  teams_disabled: "errors.teamsDisabled",
  teams_need_four: "errors.teamsNeedFour",
  teams_unbalanced: "errors.teamsUnbalanced",
  kick_locked_teams: "errors.kickLockedTeams",
  cannot_catch_partner: "errors.cannotCatchPartner",
  invalid_room_code: "errors.invalidRoomCode",
  invalid_action: "errors.invalidAction",
  invalid_json: "errors.invalidJson",
  payload_too_large: "errors.payloadTooLarge",
  origin_not_allowed: "errors.originNotAllowed",
  rate_limited: "errors.rateLimited"
};

// Floating toast instead of an in-flow banner: it never pushes the board
// around, dismisses itself, and translates known server error codes.
function ErrorToast() {
  const t = useTranslations();
  const error = useRoomStore((state) => state.error);
  const setError = useRoomStore((state) => state.setError);

  useEffect(() => {
    if (!error) {
      return undefined;
    }

    const id = window.setTimeout(() => setError(""), 3500);
    return () => window.clearTimeout(id);
  }, [error, setError]);

  const messageKey = error?.code ? ERROR_MESSAGE_KEYS[error.code] : undefined;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-[70] flex justify-center px-4">
      <AnimatePresence>
        {error ? (
          <motion.div
            key={error.id}
            initial={{ opacity: 0, y: -16, scale: 0.92 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: -10, scale: 0.95 }}
            transition={{ type: "spring", stiffness: 420, damping: 26 }}
            className="shake flex max-w-[92vw] items-center gap-2 rounded-full border border-red-400/45 bg-[#33100b]/95 px-4 py-2 text-sm font-bold text-red-100 shadow-[0_12px_32px_rgba(0,0,0,0.45)]"
            role="alert"
          >
            <span aria-hidden="true">⚠️</span>
            <span className="min-w-0 truncate">{messageKey ? t(messageKey) : error.message}</span>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

function SettingsSection({
  title,
  icon,
  children,
  open = false
}: {
  title: string;
  icon: ReactNode;
  children: ReactNode;
  open?: boolean;
}) {
  return (
    <details className="settings-section" open={open}>
      <summary>
        <span className="settings-section-icon" aria-hidden="true">{icon}</span>
        <span>{title}</span>
        <span className="settings-section-chevron" aria-hidden="true" />
      </summary>
      <div className="settings-section-body">{children}</div>
    </details>
  );
}

export function Lobby({
  snapshot,
  code,
  send,
  onEditProfile
}: {
  snapshot: GameSnapshot;
  code: string;
  send: (type: string, payload?: unknown) => void;
  onEditProfile?: () => void;
}) {
  const t = useTranslations();
  const slideRef = useListSlide(DEFAULT_SLIDE);
  const me = snapshot.players.find((player) => player.id === snapshot.self?.id);
  const isHost = Boolean(me?.isHost);
  const visibleModeId = snapshot.settings.modeId;
  const deckBoxMinimum = Math.max(visibleModeId === "chaos" ? 2 : 1, Math.ceil(snapshot.players.length / 4));
  const deckBoxesHintKey =
    visibleModeId === "chaos"
      ? "lobby.deckBoxesHintChaos"
      : visibleModeId === "flip"
        ? "lobby.deckBoxesHintFlip"
        : "lobby.deckBoxesHint";
  const chaosSpecialSpawnMode = getChaosSpecialSpawnMode(snapshot.settings.modeOptions);
  const chaosSpecialSpawnPercent = getChaosSpecialSpawnPercent(snapshot.settings.modeOptions);
  const chaosDeckSlots = snapshot.settings.deckBoxes * 128;
  const chaosSpecialEstimate = Math.round(chaosDeckSlots * chaosSpecialSpawnPercent / 100);
  const teamsSupported = supportsTeams(visibleModeId, snapshot.settings.scoreTarget);
  const teamsOn = snapshot.settings.teamsEnabled && teamsSupported;
  const teamsBlockedKey = !teamsSupported
    ? "lobby.teamsUnavailable"
    : snapshot.players.length > TEAM_PLAYER_COUNT
      ? "lobby.teamsNeedFour"
      : null;
  const teamCounts = TEAMS.map((team) => snapshot.players.filter((player) => player.team === team).length);
  const startBlockedKey = teamsOn
    ? snapshot.players.length !== TEAM_PLAYER_COUNT
      ? "lobby.teamsNeedFour"
      : teamCounts.some((count) => count !== TEAM_PLAYER_COUNT / 2)
        ? "lobby.teamsUnbalanced"
        : null
    : snapshot.players.length < 2
      ? "lobby.needPlayers"
      : null;
  const [copied, setCopied] = useState<"code" | "link" | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const { tier, setTier, autoDetected } = useGraphicsPreset();
  useEffect(() => afterFirstPaint(preloadGame), []);
  useEffect(() => (tier === "high" ? afterFirstPaint(preloadTable3d) : undefined), [tier]);
  const [pointer, setPointer] = useState<PointerSetting>(pointerSetting);

  function updateSetting(input: Partial<RoomSettings>) {
    send("room.updateSettings", input);
  }

  async function copy(kind: "code" | "link") {
    const value = kind === "code" ? code : window.location.href;
    try {
      await navigator.clipboard.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied(null), 1500);
    } catch {
      // clipboard unavailable (insecure context), ignore
    }
  }

  return (
    <section className="lobby-layout" data-settings-open={showSettings || undefined}>
      <div className="lobby-main">
        <ModeDeck
          mode={visibleModeId}
          canChoose={isHost && !me?.away}
          onChoose={(modeId) => updateSetting({
            modeId,
            callEnabled: modeId !== "chaos" && snapshot.settings.scoreTarget !== "lastStand",
            deckBoxes: Math.max(snapshot.settings.deckBoxes, modeId === "chaos" ? 2 : 1, Math.ceil(snapshot.players.length / 4))
          })}
        />
        <div className="surface lobby-players-panel">
          <div className="lobby-player-heading">
            <h2 className="lobby-title">{t("lobby.players")}</h2>
            <span className="player-count">{snapshot.players.length} / {snapshot.settings.maxPlayers}</span>
            <div className="lobby-actions">
              <button className="button secondary" onClick={() => copy("code")}>
                {copied === "code" ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
                {copied === "code" ? t("lobby.copied") : t("lobby.copyCode")}
              </button>
              <button className="button secondary" onClick={() => copy("link")}>
                {copied === "link" ? <Check size={16} aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
                {copied === "link" ? t("lobby.copied") : t("lobby.copyLink")}
              </button>
              <button className="button" disabled={me?.away} onClick={() => send("room.ready", { ready: !me?.ready })}>
                <Check size={16} aria-hidden="true" />
                {me?.ready ? t("lobby.notReady") : t("lobby.ready")}
              </button>
            </div>
          </div>
          {isHost && snapshot.players.length < snapshot.settings.maxPlayers ? (
            <div className="lobby-add-bot">
              <button type="button" className="button secondary !min-h-11 !px-4 text-sm" disabled={me?.away} onClick={() => send("room.addBot")}>
                <Bot size={17} aria-hidden="true" />
                {t("lobby.addBot")}
              </button>
              <p>{t("lobby.botHint")}</p>
            </div>
          ) : null}
          <div ref={slideRef} className="lobby-roster">
            <AnimatePresence initial={false}>
              {snapshot.players.map((player) => (
                <motion.div
                  key={player.id}
                  initial={{ opacity: 0, x: -16 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: 16 }}
                  className={`lobby-player-row ${player.ready ? "is-ready" : ""}`}
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <Avatar avatarId={player.avatarId} size={44} className="flex-shrink-0" />
                    <div className="min-w-0">
                      <div className="truncate font-black">
                        {teamsOn && player.team !== undefined ? <><TeamBadge team={player.team} /> </> : null}
                        {player.isHost ? <Crown size={15} aria-label={t("lobby.host")} className="mr-1 inline text-[var(--gold)]" /> : null}
                        {player.nickname}
                        {player.id === snapshot.self?.id ? <span className="text-[var(--gold)]"> ★</span> : null}
                        {player.isBot ? <span className="bot-tag">{t("lobby.botLabel")}</span> : null}
                        {player.connected ? <PingBadge ping={player.ping} playerId={player.id} /> : null}
                      </div>
                      <div className="flex items-center gap-2 text-sm text-[var(--muted)]">
                        <span className={player.ready ? "font-bold text-green-300" : ""}>
                          {player.ready ? `✓ ${t("lobby.statusReady")}` : t("lobby.statusWaiting")}
                        </span>
                        <span>·</span>
                        <span className={!player.connected ? "text-red-300" : player.away ? "text-[var(--gold)]" : ""}>
                          {!player.connected ? t("lobby.offline") : player.away ? t("lobby.away") : t("lobby.online")}
                        </span>
                      </div>
                    </div>
                  </div>
                  {isHost && !player.isHost ? (
                    <button className="button danger" onClick={() => send("room.kick", { playerId: player.id })}>
                      {t("lobby.kick")}
                    </button>
                  ) : null}
                  {player.id === snapshot.self?.id && (onEditProfile || teamsOn) ? (
                    <div className="flex shrink-0 flex-wrap items-center justify-end gap-2">
                      {onEditProfile ? (
                        <button
                          type="button"
                          className="button secondary lobby-edit-profile"
                          onClick={onEditProfile}
                          title={t("room.profileTitle")}
                        >
                          <UserPen size={15} aria-hidden="true" />
                          {t("room.rename")}
                        </button>
                      ) : null}
                      {teamsOn ? (
                        <div className="team-picker" role="group" aria-label={t("teams.choose")}>
                          {TEAMS.map((team) => (
                            <button
                              key={team}
                              type="button"
                              className={`team-choice ${team === 0 ? "is-a" : "is-b"}`}
                              aria-pressed={player.team === team}
                              disabled={player.away}
                              onClick={() => {
                                if (player.team !== team) send("room.setTeam", { team });
                              }}
                            >
                              {t("teams.name", { team: teamLetter(team) })}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </motion.div>
              ))}
            </AnimatePresence>
          </div>
        </div>
      </div>

      <aside className="surface lobby-settings-panel premium-scroll">
        <button
          type="button"
          className="lobby-settings-toggle icon-control"
          aria-controls="room-settings"
          aria-expanded={showSettings}
          aria-label={showSettings ? t("common.close") : t("lobby.settings")}
          onClick={() => setShowSettings((current) => !current)}
        >
          {showSettings ? <ArrowLeft size={21} aria-hidden="true" /> : <Settings2 size={21} aria-hidden="true" />}
        </button>
        <div id="room-settings" className="lobby-settings-body premium-scroll">
        <div className="lobby-settings-heading">
          <Settings2 size={18} aria-hidden="true" />
          <h2 className="lobby-title">{t("lobby.settings")}</h2>
        </div>
        <SettingsSection title={t("lobby.sectionBasics")} icon={<Gamepad2 size={17} />} open>
        <label className="grid gap-2">
          <span className="text-sm font-bold text-[var(--muted)]">{t("lobby.maxPlayers")}</span>
          <select
            className="field"
            disabled={!isHost || teamsOn}
            value={snapshot.settings.maxPlayers}
            onChange={(event) => updateSetting({ maxPlayers: Number(event.target.value) })}
          >
            {Array.from({ length: 9 }, (_, index) => index + 2).map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-2">
          <span className="text-sm font-bold text-[var(--muted)]">{t("lobby.turnTimer")}</span>
          <select
            className="field"
            disabled={!isHost}
            value={snapshot.settings.turnTimeoutSec}
            onChange={(event) => updateSetting({ turnTimeoutSec: Number(event.target.value) })}
          >
            {[15, 30, 45, 60].map((value) => (
              <option key={value} value={value}>
                {t("lobby.seconds", { value })}
              </option>
            ))}
          </select>
        </label>
        </SettingsSection>
        <SettingsSection title={t("lobby.sectionAutomation")} icon={<Bot size={17} />}>
        <label className="grid gap-2">
          <span className="text-sm font-bold text-[var(--muted)]">{t("lobby.absentPlayerAction")}</span>
          <select
            className="field"
            disabled={!isHost}
            value={snapshot.settings.absentPlayerAction}
            onChange={(event) => updateSetting({ absentPlayerAction: event.target.value as RoomSettings["absentPlayerAction"] })}
          >
            <option value="none">{t("lobby.absentDoNothing")}</option>
            <option value="draw">{t("lobby.absentDraw")}</option>
            <option value="autoplay">{t("lobby.absentAutoplay")}</option>
          </select>
          <span className="text-xs leading-snug text-[var(--muted)]">{t(`lobby.absentHints.${snapshot.settings.absentPlayerAction}`)}</span>
        </label>
        {snapshot.settings.absentPlayerAction === "autoplay" ? (
          <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
            <input
              type="checkbox"
              className="mt-1 h-4 w-4 accent-[var(--gold)]"
              disabled={!isHost}
              checked={snapshot.settings.autoPlayCallOne}
              onChange={(event) => updateSetting({ autoPlayCallOne: event.target.checked })}
            />
            <span className="grid gap-1">
              <span className="text-sm font-bold text-[var(--text)]">{t("lobby.autoPlayCallOne")}</span>
              <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.autoPlayCallOneHint")}</span>
            </span>
          </label>
        ) : null}
        </SettingsSection>
        <SettingsSection title={t("lobby.sectionRules")} icon={<Sparkles size={17} />} open>
        <label className="grid gap-2">
          <span className="text-sm font-bold text-[var(--muted)]">{t("lobby.scoreTarget")}</span>
          <select
            className="field"
            disabled={!isHost}
            value={snapshot.settings.scoreTarget}
            onChange={(event) => {
              const value = event.target.value;
              const scoreTarget = value === "lastStand" ? "lastStand" : (Number(value) as RoomSettings["scoreTarget"]);
              updateSetting({
                scoreTarget,
                callEnabled: visibleModeId !== "chaos" && scoreTarget !== "lastStand"
              });
            }}
          >
            <option value={0}>{t("lobby.oneRound")}</option>
            <option value={500}>{t("lobby.points500")}</option>
            <option value="lastStand">{t("lobby.lastStand")}</option>
          </select>
        </label>
        <label className="grid gap-2">
          <span className="text-sm font-bold text-[var(--muted)]">{t("lobby.deckBoxes")}</span>
          <select
            className="field"
            disabled={!isHost}
            value={Math.max(snapshot.settings.deckBoxes, deckBoxMinimum)}
            onChange={(event) => updateSetting({ deckBoxes: Number(event.target.value) })}
          >
            {Array.from({ length: 6 }, (_, index) => index + 1).map((value) => (
              <option key={value} value={value} disabled={value < deckBoxMinimum}>
                {t("lobby.deckBoxOption", { count: value })}
              </option>
            ))}
          </select>
          <span className="text-xs leading-snug text-[var(--muted)]">
            {t(deckBoxesHintKey, { count: deckBoxMinimum })}
          </span>
        </label>
        {visibleModeId === "chaos" ? (
          <label className="grid gap-2">
            <span className="text-sm font-bold text-[var(--muted)]">{t("lobby.chaosSpecialSpawn")}</span>
            <select
              className="field"
              disabled={!isHost}
              value={chaosSpecialSpawnMode}
              onChange={(event) => updateSetting({
                modeOptions: {
                  ...snapshot.settings.modeOptions,
                  chaosSpecialSpawnMode: event.target.value as "fixed" | "percentage",
                  chaosSpecialSpawnPercent
                }
              })}
            >
              <option value="fixed">{t("lobby.chaosSpecialSpawnFixed")}</option>
              <option value="percentage">{t("lobby.chaosSpecialSpawnPercentage")}</option>
            </select>
            {chaosSpecialSpawnMode === "percentage" ? (
              <>
                <span className="text-sm font-bold text-[var(--muted)]">{t("lobby.chaosSpecialPercent")}</span>
                <input
                  className="field"
                  type="number"
                  min={0}
                  max={100}
                  step={1}
                  disabled={!isHost}
                  value={chaosSpecialSpawnPercent}
                  onChange={(event) => {
                    const value = Math.min(100, Math.max(0, Number(event.target.value) || 0));
                    updateSetting({
                      modeOptions: {
                        ...snapshot.settings.modeOptions,
                        chaosSpecialSpawnMode: "percentage",
                        chaosSpecialSpawnPercent: value
                      }
                    });
                  }}
                />
                <span className="text-xs leading-snug text-[var(--muted)]">
                  {t("lobby.chaosSpecialSpawnHint", { percent: chaosSpecialSpawnPercent, count: chaosSpecialEstimate, total: chaosDeckSlots })}
                </span>
              </>
            ) : null}
          </label>
        ) : null}
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.allowMidGameJoin}
            onChange={(event) => updateSetting({ allowMidGameJoin: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.allowMidGameJoin")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.allowMidGameJoinHint")}</span>
          </span>
        </label>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.batchEnabled}
            onChange={(event) => updateSetting({ batchEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.batch")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.batchHint")}</span>
          </span>
        </label>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.jumpInEnabled}
            onChange={(event) => updateSetting({ jumpInEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.jumpIn")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.jumpInHint")}</span>
          </span>
        </label>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.stackingEnabled}
            onChange={(event) => updateSetting({ stackingEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.stacking")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.stackingHint")}</span>
          </span>
        </label>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.deflectEnabled}
            onChange={(event) => updateSetting({ deflectEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.deflect")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.deflectHint")}</span>
          </span>
        </label>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.challengeEnabled}
            onChange={(event) => updateSetting({ challengeEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t(snapshot.settings.modeId === "flip" ? "lobby.challengeFlip" : "lobby.challenge")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t(snapshot.settings.modeId === "flip" ? "lobby.challengeFlipHint" : "lobby.challengeHint")}</span>
          </span>
        </label>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.callEnabled}
            onChange={(event) => updateSetting({ callEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.call")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.callHint")}</span>
          </span>
        </label>
        <label className="setting-card flex min-h-11 items-center gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost || teamsBlockedKey !== null}
            checked={teamsOn}
            onChange={(event) => updateSetting({ teamsEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.teams")}</span>
            {isHost && teamsBlockedKey ? <span className="text-xs leading-snug text-[var(--muted)]">{t(teamsBlockedKey)}</span> : null}
          </span>
        </label>
        </SettingsSection>
        <SettingsSection title={t("lobby.sectionControls")} icon={<Accessibility size={17} />}>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <input
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--gold)]"
            disabled={!isHost}
            checked={snapshot.settings.keyboardShortcutsEnabled}
            onChange={(event) => updateSetting({ keyboardShortcutsEnabled: event.target.checked })}
          />
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.keyboardShortcuts")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.keyboardShortcutsHint")}</span>
          </span>
        </label>
        </SettingsSection>
        <SettingsSection title={t("lobby.sectionGraphics")} icon={<Monitor size={17} />}>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.graphicsQuality")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{autoDetected ? t("lobby.graphicsAuto") : ""}</span>
          </span>
          <select
            className="field ml-auto w-auto min-w-[100px]"
            value={tier}
            onChange={(event) => setTier(event.target.value as "high" | "low")}
          >
            <option value="high">{t("lobby.graphicsHigh")}</option>
            <option value="low">{t("lobby.graphicsLow")}</option>
          </select>
        </label>
        <label className="setting-card flex items-start gap-3 rounded-xl border border-[var(--line)] bg-black/20 p-3">
          <span className="grid gap-1">
            <span className="text-sm font-bold text-[var(--text)]">{t("lobby.pointer")}</span>
            <span className="text-xs leading-snug text-[var(--muted)]">{t("lobby.pointerHint")}</span>
          </span>
          <select
            className="field ml-auto w-auto min-w-[100px]"
            value={pointer}
            onChange={(event) => {
              const next = event.target.value as PointerSetting;
              setPointer(next);
              setPointerSetting(next);
            }}
          >
            <option value="auto">{t("lobby.pointerAuto")}</option>
            <option value="mouse">{t("lobby.pointerMouse")}</option>
            <option value="trackpad">{t("lobby.pointerTrackpad")}</option>
          </select>
        </label>
        </SettingsSection>
        </div>
        {isHost ? (
          <button className="button" disabled={startBlockedKey !== null} onClick={() => send("game.start")}>
            {t(startBlockedKey ?? "lobby.start")}
          </button>
        ) : (
          <p className="lobby-waiting-host">
            <Loader2 size={15} aria-hidden="true" className="lobby-waiting-host-spin" />
            {t("lobby.waitingHost")}
          </p>
        )}
      </aside>
    </section>
  );
}

export function Board({
  snapshot,
  send,
  onLeave,
  selectedCard,
  setSelectedCard,
  rulesOpen,
  onOpenRules
}: {
  snapshot: GameSnapshot;
  send: (type: string, payload?: unknown) => void;
  onLeave: () => void;
  selectedCard: Card | null;
  setSelectedCard: (card: Card | null) => void;
  rulesOpen: boolean;
  onOpenRules: () => void;
}) {
  const t = useTranslations();
  const [batchSelecting, setBatchSelecting] = useState(false);
  const [batchShortcutCommand, setBatchShortcutCommand] = useState<BatchShortcutCommand | null>(null);
  const [utilityPanel, setUtilityPanel] = useState<UtilityPanel | null>(null);
  const [canDock, setCanDock] = useState(false);
  const [sidebarHidden, setSidebarHidden] = useState(false);
  useEffect(() => {
    setSidebarHidden(safeGet("congcard:sidebar-hidden") === "1");
    const query = window.matchMedia("(min-width: 1100px) and (min-height: 600px)");
    const update = () => setCanDock(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const docked = canDock && !sidebarHidden;
  const toggleSidebar = useCallback(() => {
    const next = !sidebarHidden;
    setSidebarHidden(next);
    if (next) {
      safeSet("congcard:sidebar-hidden", "1");
      setUtilityPanel(null);
    } else {
      safeRemove("congcard:sidebar-hidden");
    }
  }, [sidebarHidden]);
  const reactions = useReactionSender(send);
  const [seenSwapId, setSeenSwapId] = useState(snapshot.pendingHandSwap?.id);
  const [handGeneration, setHandGeneration] = useState(0);
  if (seenSwapId !== snapshot.pendingHandSwap?.id) {
    setSeenSwapId(snapshot.pendingHandSwap?.id);
    // A finished exchange replaces every card, so the hand and its batch command start over.
    if (seenSwapId !== undefined) {
      setHandGeneration((current) => current + 1);
      setBatchShortcutCommand(null);
    }
  }
  const eventLockUntil = useRoomStore((state) => state.eventLockUntil);
  const clockOffset = useRoomStore((state) => state.clockOffset);
  // The store keeps the lock in local time; everything else here is server time.
  const eventLockEnd = eventLockUntil + clockOffset;
  const now = useNowAt(eventLockEnd, snapshot.oneWindow?.opensAt, snapshot.oneWindow?.deadline);
  const selfRole = snapshot.self?.role ?? "spectator";
  const isPlayer = selfRole === "player";
  const me = isPlayer ? snapshot.players.find((player) => player.id === snapshot.self?.id) : undefined;
  const finished = Boolean(me?.finishedRank);
  const playerAway = Boolean(me?.away);
  const paused = Boolean(snapshot.pauseReason);
  const isMyTurn =
    isPlayer && !finished && !playerAway && !paused && snapshot.phase === "playing" && snapshot.currentPlayerId === snapshot.self?.id && !snapshot.pendingChallenge;
  const eventLocked = now < eventLockEnd;
  const batchResolving = Boolean(snapshot.pendingBatchPlay);
  const flipResolving = Boolean(snapshot.pendingFlip);
  const pendingDraw = snapshot.pendingDraw;
  const drawResolving = Boolean(pendingDraw);
  const effectBlocking = isEffectBlocking(snapshot);
  // While you hunt for a Wild Draw Color, the controls + collection inflate the
  // hand row; flag it so the board lets the table compress instead of growing
  // the page past the viewport (a scrollbar that vanished on dismount).
  const selfColorDraw = isSelfColorHunt(snapshot);
  const actionLocked = Boolean(snapshot.oneWindow) || eventLocked || playerAway || paused || batchResolving || flipResolving || drawResolving || effectBlocking;
  // The server's window runs on through local animations and card picking, so
  // neither may hide the One and Catch buttons.
  const canCallOne =
    isPlayer &&
    !finished &&
    !playerAway &&
    !batchResolving &&
    !drawResolving &&
    snapshot.oneWindow?.playerId === snapshot.self?.id &&
    snapshot.self?.hand.length === 1 &&
    !me?.calledOne;
  const canTakeStack =
    isMyTurn &&
    !snapshot.pendingChallenge &&
    snapshot.pendingStack?.targetPlayerId === snapshot.self?.id &&
    !actionLocked &&
    !batchSelecting;
  const canDraw =
    (isMyTurn && !snapshot.pendingStack && !snapshot.self?.drawnCardId && !actionLocked && !batchSelecting) || Boolean(canTakeStack);
  const oneTarget =
    isPlayer && !finished && !playerAway && !batchResolving && !drawResolving && snapshot.oneWindow && snapshot.oneWindow.playerId !== me?.id &&
    !arePartners(snapshot, me?.id, snapshot.oneWindow.playerId)
      ? snapshot.players.find((player) => player.id === snapshot.oneWindow?.playerId && player.cardCount === 1 && !player.calledOne)
      : undefined;
  const oneWindow = snapshot.oneWindow;
  const callShortcutReady = Boolean(canCallOne) && isShortcutWindowOpen(oneWindow, now);
  const catchShortcutTarget =
    oneTarget && isShortcutWindowOpen(oneWindow, now) ? oneTarget : undefined;
  const canPass = Boolean(isMyTurn && snapshot.self?.drawnCardId && !actionLocked && !batchSelecting && !selectedCard);
  const canBatch = !selectedCard && batchCardGroups(snapshot, actionLocked).length > 0;
  const canBatchChallengeStack = Boolean(
    canBatch &&
      snapshot.pendingChallenge?.challengerId === snapshot.self?.id &&
      snapshot.pendingStack?.challengeable &&
      snapshot.pendingStack.targetPlayerId === snapshot.self?.id
  );
  const manualColorDrawReady = Boolean(
    pendingDraw?.playerId === snapshot.self?.id &&
      pendingDraw?.reason === "colorHunt" &&
      pendingDraw?.mode === "manual" &&
      !pendingDraw?.reveal &&
      !playerAway
  );
  const jumpInShortcutCard = jumpInCardInHand(snapshot);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented || shouldIgnoreShortcut(event)) {
        return;
      }

      const key = shortcutKey(event);
      if (!key) {
        return;
      }

      const command = resolveGameShortcut(key, {
        enabled: snapshot.settings.keyboardShortcutsEnabled,
        canDraw: (canDraw || manualColorDrawReady) && !selectedCard && !rulesOpen,
        canPass: canPass && !rulesOpen,
        canCallOne: callShortcutReady && !selectedCard && !snapshot.pendingChallenge && !rulesOpen,
        catchTargetId: !selectedCard && !snapshot.pendingChallenge && !rulesOpen ? catchShortcutTarget?.id : undefined,
        canJumpIn: Boolean(jumpInShortcutCard) && !selectedCard && !rulesOpen && !batchSelecting && !batchResolving && !drawResolving && !effectBlocking,
        canBatch: canBatch && !rulesOpen,
        batchSelecting,
        canOpenRules:
          isPlayer &&
          snapshot.phase === "playing" &&
          !finished &&
          !playerAway &&
          !paused &&
          !eventLocked &&
          !batchResolving &&
          !batchSelecting &&
          !selectedCard &&
          !snapshot.pendingChallenge &&
          !rulesOpen,
        colorPickerOpen: Boolean(selectedCard)
      });

      if (!command) {
        return;
      }

      event.preventDefault();
      switch (command.type) {
        case "draw":
          send(manualColorDrawReady ? "game.drawColorCard" : "game.drawCard");
          break;
        case "pass":
          send("game.playDrawn", { play: false });
          break;
        case "callOne":
          send("game.callOne");
          break;
        case "catchOne":
          send("game.catchOne", { targetId: command.targetId });
          break;
        case "jumpIn":
          if (jumpInShortcutCard) {
            if (needsColor(jumpInShortcutCard)) {
              setSelectedCard(jumpInShortcutCard);
            } else {
              send("game.playCard", { cardId: jumpInShortcutCard.id });
            }
          }
          break;
        case "toggleBatch":
          setBatchShortcutCommand((current) => ({ id: (current?.id ?? 0) + 1, type: "toggle" }));
          break;
        case "closeBatch":
          setBatchShortcutCommand((current) => ({ id: (current?.id ?? 0) + 1, type: "close" }));
          break;
        case "closeColorPicker":
          setSelectedCard(null);
          break;
        case "openRules":
          onOpenRules();
          break;
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    actionLocked,
    batchResolving,
    batchSelecting,
    callShortcutReady,
    canBatch,
    canDraw,
    canPass,
    catchShortcutTarget,
    effectBlocking,
    eventLocked,
    finished,
    isPlayer,
    manualColorDrawReady,
    onOpenRules,
    paused,
    playerAway,
    rulesOpen,
    selectedCard,
    send,
    setSelectedCard,
    snapshot
  ]);

  useEffect(() => {
    if (!isPlayer || finished || playerAway || (selectedCard && !playableCardInHand(snapshot, selectedCard))) {
      setSelectedCard(null);
    }
  }, [finished, isPlayer, playerAway, selectedCard, setSelectedCard, snapshot]);

  // Shows a played card as "on its way" until the server answers with a new
  // state, or long enough to try again when it does not.
  const [sentCardId, setSentCardId] = useState<string | null>(null);
  useEffect(() => setSentCardId(null), [snapshot]);
  useEffect(() => {
    if (!sentCardId) return undefined;
    const id = window.setTimeout(() => setSentCardId(null), 1_500);
    return () => window.clearTimeout(id);
  }, [sentCardId]);

  // Stable callback refs keep memoized FanCard and RoundTable children from
  // re-rendering on unrelated snapshot updates such as ping ticks.
  const playActionRef = useRef((_card: Card) => {});
  playActionRef.current = (card: Card) => {
    if (!isPlayer || finished || playerAway || eventLocked || batchSelecting || batchResolving || drawResolving || effectBlocking || sentCardId) {
      return;
    }

    const playable = playableCardInHand(snapshot, card);
    if (!playable) return;

    if (needsColor(playable)) {
      setSelectedCard(playable);
      return;
    }

    setSentCardId(playable.id);
    send("game.playCard", { cardId: playable.id });
  };
  const play = useCallback((card: Card) => playActionRef.current(card), []);

  function chooseColor(color: Color) {
    if (eventLocked || playerAway || batchResolving || drawResolving || effectBlocking) {
      return;
    }

    const playable = playableCardInHand(snapshot, selectedCard);
    if (!playable) {
      setSelectedCard(null);
      return;
    }

    setSentCardId(playable.id);
    send("game.playCard", { cardId: playable.id, declaredColor: color });
    setSelectedCard(null);
  }

  const playBatchRef = useRef((_cards: Card[], _declaredColor?: Color) => {});
  playBatchRef.current = (cards: Card[], declaredColor?: Color) => {
    if (!isPlayer || finished || playerAway || eventLocked || batchResolving || drawResolving || effectBlocking) {
      return;
    }

    send("game.playBatch", {
      cardIds: cards.map((card) => card.id),
      ...(declaredColor ? { declaredColor } : {})
    });
  };
  const playBatch = useCallback((cards: Card[], declaredColor?: Color) => playBatchRef.current(cards, declaredColor), []);
  const handleDraw = useCallback(() => send("game.drawCard"), [send]);
  const handlePassDrawn = useCallback(() => send("game.playDrawn", { play: false }), [send]);

  const watching = !isPlayer || finished;
  const viewerStatus = watching ? <ViewerStatus role={selfRole} finishedRank={me?.finishedRank} /> : null;

  return (
    <>
      <div className={`play-layout${docked ? " is-docked" : ""}${watching ? " is-watching" : ""}`}>
        <GameUtilityDock
          snapshot={snapshot}
          send={send}
          docked={docked}
          canDock={canDock}
          onToggleSidebar={toggleSidebar}
          viewerStatus={docked ? viewerStatus : null}
          panel={utilityPanel ?? (docked ? "scores" : null)}
          onSelect={(next) => setUtilityPanel((current) => current === next ? null : next)}
          onClose={() => setUtilityPanel(null)}
          reactions={reactions}
        />
        <ReactionAnnouncer players={snapshot.players} />

        <section data-table-mode={snapshot.settings.modeId} className={`board${selfColorDraw ? " board--color-draw" : ""}`}>
          <TableScene snapshot={snapshot} />
          <div className="board-zone relative">
            <Suspense fallback={null}><RoundTable snapshot={snapshot} isMyTurn={isMyTurn} canDraw={canDraw} onDraw={handleDraw} /></Suspense>
            {!docked && snapshot.pendingDraw ? <DrawProgress snapshot={snapshot} /> : null}
            {snapshot.pendingChaos ? <ChaosChoicePanel snapshot={snapshot} send={send} /> : null}
            <HandSwapPanel snapshot={snapshot} send={send} />
            {paused ? <PauseBanner /> : null}
          </div>

          <div className="board-zone relative">
            <div className="contextual-action-rail">
              <UnoButton
                canCallOne={Boolean(canCallOne)}
                callWindow={
                  canCallOne && snapshot.oneWindow
                    ? {
                        opensAt: snapshot.oneWindow.opensAt,
                        deadline: snapshot.oneWindow.deadline,
                        callPending: snapshot.oneWindow.callPending,
                        callResolvesAt: snapshot.oneWindow.callResolvesAt
                      }
                    : undefined
                }
                onCallOne={() => send("game.callOne")}
                catchTarget={
                  oneTarget && snapshot.oneWindow
                    ? {
                        id: oneTarget.id,
                        nickname: oneTarget.nickname,
                        opensAt: snapshot.oneWindow.opensAt,
                        deadline: snapshot.oneWindow.deadline,
                        callPending: snapshot.oneWindow.callPending,
                        callResolvesAt: snapshot.oneWindow.callResolvesAt
                      }
                    : undefined
                }
                onCatch={(targetId) => send("game.catchOne", { targetId })}
                showKeys={snapshot.settings.keyboardShortcutsEnabled}
              />
              {isPlayer && !finished && !playerAway && !paused ? (
                <ChallengeModal
                  snapshot={snapshot}
                  send={send}
                  actionLocked={eventLocked || batchSelecting || batchResolving || effectBlocking || playerAway || paused || Boolean(selectedCard)}
                  canBatchStack={canBatchChallengeStack}
                  onBatchStack={() => setBatchShortcutCommand((current) => ({ id: (current?.id ?? 0) + 1, type: "toggle" }))}
                />
              ) : null}
            </div>
            <div className="own-reaction">
              <ReactionBubble playerId={me?.id} />
            </div>
            <div
              ref={anchorRef("hand")}
              className={`hand-panel hand-reveal panel p-3 transition-shadow duration-300 ${isMyTurn ? "my-turn-glow" : ""}`}
            >
              <TurnBanner />
              {isPlayer && !finished ? (
                <>
                  {playerAway ? <AwayHint onReturn={() => send("room.setAway", { away: false })} /> : null}
                  <div className="mb-1 flex flex-wrap items-center justify-between gap-2 px-1">
                    <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.16em] text-[var(--muted)]">
                      {!docked ? (
                        <>
                          <img src={asset(`/table/mode-${snapshot.settings.modeId}.webp`)} alt="" width="22" height="22" />
                          <span className="text-[var(--gold)]">{t(`lobby.${modeTitle[snapshot.settings.modeId]}`)}</span>
                        </>
                      ) : null}
                      <span className="hand-title max-sm:sr-only">{t("board.yourHand")}</span>
                      {me?.team !== undefined ? <TeamBadge team={me.team} /> : null}
                    </span>
                    <span className="text-xs font-bold text-[var(--muted)]">
                      {t("board.cards", { count: snapshot.self?.hand.length ?? 0 })} · {t("board.points", { score: me?.score ?? 0 })}
                    </span>
                  </div>
                  {pendingDraw?.playerId === snapshot.self?.id && pendingDraw?.reason === "colorHunt" ? (
                    <ColorDrawControls snapshot={snapshot} send={send} />
                  ) : null}
                  <Suspense fallback={null}>
                    <Hand
                      key={handGeneration}
                      snapshot={snapshot}
                      isMyTurn={isMyTurn}
                      actionLocked={actionLocked}
                      batchShortcutCommand={batchShortcutCommand}
                      sentCardId={sentCardId}
                      onPlay={play}
                      onPlayBatch={playBatch}
                      onBatchSelectionChange={setBatchSelecting}
                      onPassDrawn={handlePassDrawn}
                    />
                  </Suspense>
                </>
              ) : docked ? null : viewerStatus}
            </div>
          </div>
        </section>
      </div>

      <Suspense fallback={null}><FlightLayer /></Suspense>
      <TurnAlertLayer isMyTurn={isMyTurn} isAway={playerAway} roomCode={snapshot.code} />
      <Suspense fallback={null}><GameEventOverlay /></Suspense>
      {snapshot.phase === "roundEnd" || snapshot.phase === "gameEnd" ? (
        <Suspense fallback={null}>
          <RoundEndOverlay snapshot={snapshot} send={send} onLeave={onLeave} reactions={reactions} />
        </Suspense>
      ) : null}
      <AnimatePresence>
        {selectedCard ? <ColorPicker disabled={eventLocked} flipSide={snapshot.flipSide} onPick={chooseColor} onCancel={() => setSelectedCard(null)} /> : null}
      </AnimatePresence>
    </>
  );
}

// Makes the auto-play behavior legible to a player who marked themselves away,
// with a one-tap path back to taking their own turns.
function AwayHint({ onReturn }: { onReturn: () => void }) {
  const t = useTranslations();

  return (
    <div className="away-hint mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--gold)]/45 bg-[var(--gold)]/10 px-3 py-2">
      <div className="min-w-0">
        <div className="display text-sm font-black text-[var(--gold)]">{t("board.awaySelf")}</div>
        <div className="text-xs text-[var(--muted)]">{t("board.awaySelfHint")}</div>
      </div>
      <button type="button" className="button" onClick={onReturn}>
        {t("room.return")}
      </button>
    </div>
  );
}

function PauseBanner() {
  const t = useTranslations();

  return (
    <div className="pointer-events-none absolute inset-x-3 top-3 z-30 flex justify-center">
      <div className="panel max-w-md border-[var(--gold)]/70 bg-[#1f1a0a]/90 px-4 py-3 text-center shadow-[0_0_28px_rgba(242,193,78,0.25)]">
        <div className="display text-base font-black text-[var(--gold)]">{t("board.paused")}</div>
        <div className="mt-1 text-xs font-bold text-[var(--muted)]">{t("board.pausedHint")}</div>
      </div>
    </div>
  );
}

function ChaosChoicePanel({ snapshot, send }: { snapshot: GameSnapshot; send: (type: string, payload?: unknown) => void }) {
  const t = useTranslations();
  const pending = snapshot.pendingChaos;
  const selfId = snapshot.self?.id;
  if (!pending || pending.chooserId !== selfId) {
    return null;
  }

  if (pending.phase === "chooseTarget") {
    const targets = snapshot.players.filter((player) => pending.eligibleTargetIds?.includes(player.id));
    return (
      <div className="chaos-choice pointer-events-auto absolute inset-x-3 bottom-3 z-30 mx-auto max-w-xl rounded-2xl border border-white/15 bg-black/82 p-3 shadow-2xl">
        <div className="mb-2 text-center text-sm font-black uppercase text-[var(--gold)]">{t("chaos.chooseTarget")}</div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {targets.map((player) => (
            <button
              key={player.id}
              type="button"
              className="button secondary"
              onClick={() => send("game.chooseChaosTarget", { targetId: player.id })}
            >
              {player.nickname}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (pending.phase === "chooseCard" && pending.selectableCards?.length) {
    const target = snapshot.players.find((player) => player.id === pending.targetId);
    return (
      <div className="chaos-choice pointer-events-auto absolute inset-x-3 bottom-3 z-30 mx-auto max-w-3xl rounded-2xl border border-white/15 bg-black/82 p-3 shadow-2xl">
        <div className="mb-2 text-center text-sm font-black uppercase text-[var(--gold)]">
          {t("chaos.chooseCard", { name: target?.nickname ?? "" })}
        </div>
        <div className="thin-scroll flex max-h-36 gap-2 overflow-x-auto pb-1">
          {pending.selectableCards.map((card: ChaosSelectableCard) => (
            <button
              key={card.id}
              type="button"
              className="grid shrink-0 justify-items-center gap-1 rounded-xl border border-white/10 bg-white/5 p-1.5 hover:bg-white/10"
              onClick={() => send("game.chooseChaosCard", { cardId: card.id })}
              aria-label={`${t("chaos.choose")} ${cardText(card)}`}
            >
              <CardView card={card} small />
            </button>
          ))}
        </div>
      </div>
    );
  }

  return null;
}

function DrawProgress({ snapshot }: { snapshot: GameSnapshot }) {
  const t = useTranslations();
  const now = useNowAt(snapshot.pendingDraw?.reveal?.revealsAt);
  const pending = snapshot.pendingDraw;
  if (!pending) return null;
  const recipient = snapshot.players.find((player) => player.id === pending.playerId);
  const total = pending.totalCount;
  const displayCount = pending.reveal?.index ?? pending.drawnCount;
  const progress = total
    ? t("board.drawProgressFixed", { current: displayCount, total })
    : pending.reason === "colorHunt"
      ? t("board.drawProgressColor", {
          drawn: displayCount,
          current: pending.matchesFound ?? 0,
          total: pending.requiredMatches ?? 1,
          color: pending.targetColor ? t(`colors.${pending.targetColor}`) : ""
        })
      : t("board.drawProgress", { count: pending.drawnCount });
  const revealVisible = Boolean(pending.reveal && now >= pending.reveal.revealsAt);
  const completedFaces = pending.revealedCards ?? [];
  const completedCards = Array.from({ length: pending.drawnCount }, (_, index) => completedFaces[index]);
  const visibleCardCount = completedCards.length + (pending.reveal ? 1 : 0);

  return (
    <div className="draw-progress pointer-events-none absolute right-2 top-2 z-30 flex max-w-[calc(100%-16px)] justify-end">
      <div className="draw-progress-panel" role="status" aria-live="polite">
        <div className="draw-progress-header">
          <div className="display truncate text-sm font-black">{t("board.drawingFor", { name: recipient?.nickname ?? t("board.waiting") })}</div>
          <div className="text-xs font-bold text-[var(--gold)]">{progress}</div>
        </div>
        {completedCards.length > 0 || pending.reveal ? (
          <div
            className="draw-collection-row"
            style={{ "--draw-card-count": Math.max(1, visibleCardCount) } as CSSProperties}
          >
            {completedCards.map((card, index) => (
              <span key={`drawn-${index}`} className="draw-collection-card" style={{ zIndex: index + 1 }}>
                {card ? <CardView card={card} small /> : <CardView hidden small />}
              </span>
            ))}
            {pending.reveal ? (
              <span className="draw-collection-card current" style={{ zIndex: visibleCardCount + 1 }}>
                {revealVisible && pending.reveal.visibleCard ? <CardView card={pending.reveal.visibleCard} small /> : <CardView hidden small />}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ColorDrawControls({ snapshot, send }: { snapshot: GameSnapshot; send: (type: string, payload?: unknown) => void }) {
  const t = useTranslations();
  const pending = snapshot.pendingDraw;
  const seconds = useSecondsLeft(pending?.deadline) ?? 0;
  if (!pending || pending.reason !== "colorHunt") return null;
  const busy = Boolean(pending.reveal);

  return (
    <div className="color-draw-controls" role="region" aria-label={t("board.colorDrawTitle")}>
      <div className="min-w-0">
        <div className="display text-sm font-black text-[var(--gold)]">{t("board.colorDrawTitle")}</div>
        <div className="text-xs text-[var(--muted)]">
          {t("board.colorDrawStatus", {
            found: pending.matchesFound ?? 0,
            required: pending.requiredMatches ?? 1,
            color: pending.targetColor ? t(`colors.${pending.targetColor}`) : "",
            seconds
          })}
        </div>
      </div>
      <div className="flex flex-wrap justify-end gap-2">
        {pending.mode === "choice" ? (
          <>
            <button type="button" className="button secondary" disabled={busy} onClick={() => send("game.chooseColorDraw", { mode: "manual" })}>
              {t("board.manualDraw")}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => send("game.chooseColorDraw", { mode: "auto" })}>
              {t("board.autoDrawColor")}
            </button>
          </>
        ) : pending.mode === "manual" ? (
          <button type="button" className="button" disabled={busy} aria-keyshortcuts="D" onClick={() => send("game.drawColorCard")}>
            {busy ? t("board.revealingCard") : t("board.drawNextCard")}
          </button>
        ) : (
          <span className="rounded-full bg-black/35 px-3 py-2 text-xs font-black text-[var(--muted)]">{t("board.autoDrawing")}</span>
        )}
      </div>
    </div>
  );
}

function ViewerStatus({ role, finishedRank }: { role: ParticipantRole; finishedRank?: number }) {
  const t = useTranslations();
  const statusKey = finishedRank ? "board.finishedRound" : role === "waiting" ? "board.waitingNextRound" : "board.spectatingOnly";
  return (
    <div className="viewer-status" role="status">
      {finishedRank ? <Trophy size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      {finishedRank ? t(statusKey, { rank: finishedRank }) : t(statusKey)}
      <span className="sr-only">{t("board.readOnlyView")}</span>
    </div>
  );
}

type UtilityPanel = "log" | "scores" | "viewers" | "chat" | "reactions";

const UTILITY_PANEL_TITLES: Record<UtilityPanel, string> = {
  log: "board.log",
  scores: "board.scoreboard",
  viewers: "board.viewers",
  chat: "chat.title",
  reactions: "reactions.title"
};

function GameUtilityDock({
  snapshot,
  send,
  docked,
  canDock,
  onToggleSidebar,
  viewerStatus,
  panel,
  onSelect,
  onClose,
  reactions
}: {
  snapshot: GameSnapshot;
  send: (type: string, payload?: unknown) => void;
  docked: boolean;
  canDock: boolean;
  onToggleSidebar: () => void;
  viewerStatus: ReactNode;
  panel: UtilityPanel | null;
  onSelect: (panel: UtilityPanel) => void;
  onClose: () => void;
  reactions: ReactionSender;
}) {
  const t = useTranslations();
  const away = Boolean(snapshot.players.find((player) => player.id === snapshot.self?.id)?.away);
  const chatCount = useRoomStore((state) => state.chat.length);
  const [seenChatCount, setSeenChatCount] = useState(chatCount);
  useEffect(() => {
    if (panel === "chat" || chatCount < seenChatCount) {
      setSeenChatCount(chatCount);
    }
  }, [chatCount, panel, seenChatCount]);
  const unreadChat = panel === "chat" ? 0 : Math.max(0, chatCount - seenChatCount);
  const reactionTrigger = useRef<HTMLButtonElement | null>(null);
  const reactionsOpen = panel === "reactions";
  const close = () => {
    onClose();
    if (reactionsOpen) reactionTrigger.current?.focus();
  };
  const closeReactionsRef = useRef(close);
  closeReactionsRef.current = close;

  useEffect(() => {
    if (!reactionsOpen) return undefined;

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      closeReactionsRef.current();
    }

    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [reactionsOpen]);
  const entries = snapshot.actionLog.slice(-12).reverse();
  const lastStand = snapshot.settings.scoreTarget === "lastStand";
  const sortedPlayers = [...snapshot.players].sort((a, b) =>
    lastStand
      ? (a.finishedRank ?? snapshot.players.length + 1) - (b.finishedRank ?? snapshot.players.length + 1) || a.seat - b.seat
      : b.score - a.score || a.seat - b.seat
  );

  return (
    <div className="game-utility-root">
      {docked ? (
        <div className="table-mode">
          <img src={asset(`/table/mode-${snapshot.settings.modeId}.webp`)} alt="" width="52" height="52" />
          <div className="min-w-0 flex-1">
            <strong>{t(`lobby.${modeTitle[snapshot.settings.modeId]}`)}</strong>
            <span>{lastStand ? t("lobby.lastStand") : t("board.viewersCount", { count: snapshot.viewers.length })}</span>
          </div>
          <button
            type="button"
            className="icon-control"
            onClick={onToggleSidebar}
            aria-label={t("board.hideSidebar")}
            title={t("board.hideSidebar")}
          >
            <PanelRightClose size={18} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {viewerStatus}
      <nav className="game-utility-nav" aria-label={t("board.tableTools")}>
        {canDock && !docked ? (
          <button
            type="button"
            onClick={onToggleSidebar}
            aria-label={t("board.showSidebar")}
            title={t("board.showSidebar")}
          >
            <PanelRightOpen size={18} aria-hidden="true" />
            <span>{t("board.showSidebar")}</span>
          </button>
        ) : null}
        <button type="button" className={panel === "log" ? "is-active" : ""} aria-pressed={panel === "log"} onClick={() => onSelect("log")} title={t("board.log")}>
          <List size={18} aria-hidden="true" />
          <span>{t("board.log")}</span>
        </button>
        <button type="button" className={panel === "scores" ? "is-active" : ""} aria-pressed={panel === "scores"} onClick={() => onSelect("scores")} title={t("board.scoreboard")}>
          <Trophy size={18} aria-hidden="true" />
          <span>{t("board.scoreboard")}</span>
        </button>
        <button
          type="button"
          className={panel === "viewers" ? "is-active" : ""}
          aria-pressed={panel === "viewers"}
          aria-label={t("board.viewers")}
          title={t("board.viewers")}
          onClick={() => onSelect("viewers")}
        >
          <Eye size={18} aria-hidden="true" />
          <span>{snapshot.viewers.length}</span>
        </button>
        <button
          type="button"
          className={`relative ${panel === "chat" ? "is-active" : ""}`}
          aria-pressed={panel === "chat"}
          aria-label={t("chat.title")}
          title={t("chat.title")}
          onClick={() => onSelect("chat")}
        >
          <MessageCircle size={18} aria-hidden="true" />
          <span>{t("chat.title")}</span>
          {unreadChat > 0 ? (
            <em className="chat-unread-dot" aria-label={String(unreadChat)}>
              {unreadChat > 9 ? "9+" : unreadChat}
            </em>
          ) : null}
        </button>
        {snapshot.self?.role === "player" ? (
          <button
            ref={reactionTrigger}
            type="button"
            className={`quick-tool${reactionsOpen ? " is-active" : ""}`}
            onClick={() => onSelect("reactions")}
            title={t("reactions.title")}
            aria-expanded={reactionsOpen}
          >
            <SmilePlus size={18} aria-hidden="true" />
            <span>{t("reactions.title")}</span>
          </button>
        ) : null}
      </nav>
      {docked ? (
        panel ? (
          <aside className="game-utility-panel surface premium-scroll">
            <header>
              <div>
                <h2 className="display mt-1 text-lg font-black">{t(UTILITY_PANEL_TITLES[panel])}</h2>
              </div>
              {panel === "scores" ? (
                <span className="score-count">{sortedPlayers.length}</span>
              ) : (
                <button type="button" className="icon-control" onClick={close} aria-label={t("common.close")}>
                  <X size={18} aria-hidden="true" />
                </button>
              )}
            </header>
            <UtilityPanelBody
              panel={panel}
              entries={entries}
              sortedPlayers={sortedPlayers}
              lastStand={lastStand}
              docked={true}
              away={away}
              reactions={reactions}
              snapshot={snapshot}
              send={send}
            />
          </aside>
        ) : null
      ) : (
        <AnimatePresence>
          {panel ? (
            <motion.aside
              className="game-utility-panel surface premium-scroll"
              initial={{ opacity: 0, x: 14, scale: 0.97 }}
              animate={{ opacity: 1, x: 0, scale: 1 }}
              exit={{ opacity: 0, x: 12, scale: 0.98 }}
              transition={{ duration: 0.18 }}
            >
              <header>
                <div>
                  <p className="section-label">{t("common.appName")}</p>
                  <h2 className="display mt-1 text-lg font-black">{t(UTILITY_PANEL_TITLES[panel])}</h2>
                </div>
                <button type="button" className="icon-control" onClick={close} aria-label={t("common.close")}>
                  <X size={18} aria-hidden="true" />
                </button>
              </header>
              <UtilityPanelBody
                panel={panel}
                entries={entries}
                sortedPlayers={sortedPlayers}
                lastStand={lastStand}
                docked={false}
                away={away}
                reactions={reactions}
                snapshot={snapshot}
                send={send}
              />
            </motion.aside>
          ) : null}
        </AnimatePresence>
      )}
      {docked && snapshot.pendingDraw ? <DrawProgress snapshot={snapshot} /> : null}
    </div>
  );
}

function UtilityPanelBody({
  panel,
  entries,
  sortedPlayers,
  lastStand,
  docked,
  away,
  reactions,
  snapshot,
  send
}: {
  panel: UtilityPanel;
  entries: GameSnapshot["actionLog"];
  sortedPlayers: GameSnapshot["players"];
  lastStand: boolean;
  docked: boolean;
  away: boolean;
  reactions: ReactionSender;
  snapshot: GameSnapshot;
  send: (type: string, payload?: unknown) => void;
}) {
  const t = useTranslations();
  return (
    <>
      {panel === "log" ? (
        <div className="game-utility-list">
          {entries.map((entry, index) => (
            <div
              key={entry.seq}
              className="flex items-start gap-1.5"
              style={{ opacity: 0.45 + 0.55 * ((entries.length - index) / entries.length) }}
            >
              <span aria-hidden="true">{LOG_ICON[entry.type] ?? "•"}</span>
              <span className="min-w-0 flex-1">{translateLog(entry.message, t as Translate)}</span>
            </div>
          ))}
        </div>
      ) : null}

      {panel === "reactions" ? <ReactionMenu disabled={reactions.coolingDown || away} onSend={reactions.sendReaction} /> : null}

      {panel === "chat" ? (
        <div className="game-utility-chat">
          <RoundChat
            players={snapshot.players}
            selfId={snapshot.self?.id}
            canSend={Boolean(snapshot.self?.role === "player" && !away)}
            send={send}
          />
        </div>
      ) : null}

      {panel === "scores" ? (
        <div className="game-utility-list viewer-scores">
          {sortedPlayers.map((player, index) => (
            <div key={player.id} className="game-score-row" data-self={player.id === snapshot.self?.id || undefined}>
              {!lastStand ? <span className="game-score-rank">{index + 1}</span> : null}
              <Avatar avatarId={player.avatarId} size={30} />
              {player.team !== undefined ? <TeamBadge team={player.team} /> : null}
              <span className="min-w-0 flex-1 truncate font-black">{player.nickname}</span>
              {!player.connected ? <span className="text-red-300">{t("lobby.offline")}</span> :
                player.away ? <span>{t("lobby.away")}</span> :
                player.autoPlay ? <span>{t(snapshot.settings.absentPlayerAction === "autoplay" ? "board.autoPlay" : "board.autoDraw")}</span> : null}
              <strong className="score-value">
                {lastStand
                  ? player.finishedRank ? t("roundEnd.placement", { rank: player.finishedRank }) : t("board.cards", { count: player.cardCount })
                  : player.score}
              </strong>
            </div>
          ))}
        </div>
      ) : null}

      {docked && panel === "scores" && sortedPlayers.length <= 6 && entries.length > 0 ? (
        <div className="recent-plays">
          <h3>{t("board.log")}</h3>
          <ol>
            {entries.slice(0, 3).map((entry) => (
              <li key={entry.seq}>{translateLog(entry.message, t as Translate)}</li>
            ))}
          </ol>
        </div>
      ) : null}

      {panel === "viewers" ? (
        <div className="game-utility-list">
          {snapshot.viewers.length === 0 ? (
            <p className="py-8 text-center text-sm text-[var(--muted)]">{t("board.noViewers")}</p>
          ) : snapshot.viewers.map((viewer) => (
            <div key={viewer.id} className="game-score-row">
              <Avatar avatarId={viewer.avatarId} size={30} />
              <span className="min-w-0 flex-1 truncate font-black">{viewer.nickname}</span>
              <span className="text-xs font-bold text-[var(--muted)]">{t(`board.roles.${viewer.role}`)}</span>
            </div>
          ))}
        </div>
      ) : null}
    </>
  );
}
