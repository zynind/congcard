"use client";

import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { AnimatePresence, m as motion, useReducedMotion } from "framer-motion";
import { useTranslations } from "next-intl";
import { Trophy } from "lucide-react";
import { TEAM_PLAYER_COUNT, type GameSnapshot, type PublicPlayer } from "@congcard/shared/protocol";
import { CHAOS_BUST_RESULT_SETTLE_MS } from "@/lib/events";
import { useRoomStore } from "@/lib/store";
import { useGraphicsPreset } from "./AnimationProvider";
import { Avatar } from "./Avatar";
import { RoundChat } from "./RoundChat";
import { ReactionBubble, ReactionMenu, type ReactionSender } from "./ReactionMenu";
import { TeamBadge, TEAMS, teamLetter } from "./TeamBadge";

const CONFETTI_COLORS = ["var(--red)", "var(--yellow)", "var(--green)", "var(--blue)", "var(--gold)"];
const CONFETTI_PIECES = Array.from({ length: 28 }, (_, index) => {
  const left = ((index * 37) % 100) + 1;
  const delay = (index % 7) * 0.22;
  const duration = 4 - delay - (index % 5) * 0.12;
  const size = 7 + (index % 4) * 3;
  return {
    left: `${left}%`,
    width: size,
    height: size * 1.6,
    background: CONFETTI_COLORS[index % CONFETTI_COLORS.length]!,
    "--cf-dur": `${duration.toFixed(2)}s`,
    "--cf-delay": `${delay.toFixed(2)}s`,
    "--cf-dx": `${index % 2 === 0 ? 38 : -38}px`,
    "--cf-rot": `${index % 2 === 0 ? 540 : -540}deg`
  } as CSSProperties;
});
export const CONFETTI_MS = 4_000;

interface RoundEndOverlayProps {
  snapshot: GameSnapshot;
  send: (type: string, payload?: unknown) => void;
  onLeave: () => void;
  reactions?: ReactionSender;
}

export function roundEndRevealAt(snapshot: GameSnapshot, referenceNow = snapshot.serverNow ?? Date.now()): number | undefined {
  if (snapshot.phase !== "roundEnd" && snapshot.phase !== "gameEnd") {
    return undefined;
  }

  let latestEnd = 0;
  for (const event of snapshot.presentationEvents ?? []) {
    if (event.kind === "chaosBust" && event.resolvesAt + CHAOS_BUST_RESULT_SETTLE_MS > referenceNow && event.resolvesAt > latestEnd) {
      latestEnd = event.resolvesAt;
    }
  }
  return latestEnd > 0 ? latestEnd + CHAOS_BUST_RESULT_SETTLE_MS : undefined;
}

export function RoundEndOverlay({ snapshot, send, onLeave, reactions }: RoundEndOverlayProps) {
  const phaseEnded = snapshot.phase === "roundEnd" || snapshot.phase === "gameEnd";
  const revealAt = roundEndRevealAt(snapshot);
  const clockOffset = useRoomStore((state) => (revealAt ? state.clockOffset : 0));
  const [completedRevealAt, setCompletedRevealAt] = useState<number>();
  const open = phaseEnded && (!revealAt || completedRevealAt === revealAt);

  useEffect(() => {
    if (!revealAt) {
      setCompletedRevealAt(undefined);
      return undefined;
    }

    const delayMs = Math.max(0, revealAt - (Date.now() + clockOffset));
    if (delayMs === 0) {
      setCompletedRevealAt(revealAt);
      return undefined;
    }

    setCompletedRevealAt((current) => (current === revealAt ? current : undefined));
    const id = window.setTimeout(() => setCompletedRevealAt(revealAt), delayMs);
    return () => window.clearTimeout(id);
  }, [clockOffset, revealAt]);

  return (
    <AnimatePresence>
      {open ? <RoundEndDialog key="round-end" snapshot={snapshot} send={send} onLeave={onLeave} reactions={reactions} /> : null}
    </AnimatePresence>
  );
}

function RoundEndDialog({ snapshot, send, onLeave, reactions }: RoundEndOverlayProps) {
  const t = useTranslations();
  const isPlayer = snapshot.self?.role === "player";
  const playerById = new Map(snapshot.players.map((player) => [player.id, player]));
  const me = isPlayer && snapshot.self?.id ? playerById.get(snapshot.self.id) : undefined;
  const successor = snapshot.self?.role === "waiting" && snapshot.viewers.some(
    (viewer) => viewer.id === snapshot.self?.id && viewer.connected && viewer.canStartNextRound
  );
  const hostOffline = snapshot.players.some((player) => player.isHost && !player.connected);
  const winnerId = snapshot.gameWinnerId ?? snapshot.roundWinnerId;
  const winner = winnerId ? playerById.get(winnerId) : undefined;
  const lastStandRows = snapshot.lastStandPlacements
    ?.map((placement) => {
      const player = playerById.get(placement.playerId);
      return player ? { placement, player } : null;
    })
    .filter((item): item is NonNullable<typeof item> => Boolean(item));
  const ranked = [...snapshot.players].sort((a, b) => b.score - a.score);
  const showLastStand = Boolean(lastStandRows?.length);
  const roundScore = snapshot.roundScore;
  const winningTeam = snapshot.settings.teamsEnabled ? winner?.team ?? roundScore?.winnerTeam : undefined;
  const winningPair = winningTeam === undefined ? [] : snapshot.players.filter((player) => player.team === winningTeam);
  const teamGroups = winningTeam === undefined
    ? []
    : [...TEAMS]
        .sort((a, b) => Number(b === winningTeam) - Number(a === winningTeam))
        .map((team) => ({ team, players: ranked.filter((player) => player.team === team) }));
  const scoredHands = roundScore?.players.filter(
    (entry) => winningTeam === undefined || playerById.get(entry.playerId)?.team !== winningTeam
  );
  const staying = snapshot.players.filter((player) => player.connected).length;
  const joining = snapshot.settings.allowMidGameJoin
    ? snapshot.viewers.filter((viewer) => viewer.role === "waiting" && viewer.connected).length
    : 0;
  const pairMissing = snapshot.settings.teamsEnabled && staying + joining < TEAM_PLAYER_COUNT;
  const scoringRuleKey =
    snapshot.settings.modeId === "flip"
      ? "roundEnd.scoringRuleFlip"
      : snapshot.settings.modeId === "chaos"
        ? "roundEnd.scoringRuleChaos"
        : "roundEnd.scoringRule";

  return (
    <motion.div
      className="results-overlay fixed inset-0 z-[60] grid place-items-center overflow-hidden bg-black/80 p-3"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      data-testid="round-end-overlay"
    >
      <Confetti />

      <motion.div
        initial={{ scale: 0.7, y: 40 }}
        animate={{ scale: 1, y: 0 }}
        exit={{ scale: 0.85, opacity: 0 }}
        transition={{ type: "spring", stiffness: 280, damping: 24 }}
        className="mobile-modal modal-round-end panel relative grid text-center"
        role="dialog"
        aria-modal="true"
        aria-labelledby="round-end-title"
      >
        <div className="round-end-content premium-scroll">
          <div className="result-social">
            <div className="result-winner">
              <p id="round-end-title" className="text-sm font-black uppercase tracking-[0.16em] text-[var(--gold)]">
                {snapshot.phase === "gameEnd" ? t("roundEnd.gameTitle") : t("roundEnd.roundTitle")}
              </p>
              {winningTeam !== undefined ? (
                <>
                  <motion.div
                    className="mt-3 flex justify-center gap-3"
                    initial={{ scale: 0 }}
                    animate={{ scale: [0, 1.15, 1] }}
                    transition={{ delay: 0.2, duration: 0.5 }}
                  >
                    {winningPair.map((player) => (
                      <Avatar key={player.id} avatarId={player.avatarId} size={68} className="ring-4 ring-[var(--gold)]" />
                    ))}
                  </motion.div>
                  <h2 className="display mt-2 text-3xl font-black">{t("roundEnd.teamWinner", { team: teamLetter(winningTeam) })}</h2>
                  <p className="mt-1 font-bold">
                    {winningPair.length === 2
                      ? t("teams.members", { first: winningPair[0]!.nickname, second: winningPair[1]!.nickname })
                      : winningPair[0]?.nickname}
                  </p>
                </>
              ) : winner ? (
                <>
                  <motion.div
                    className="mt-3 flex justify-center"
                    initial={{ scale: 0 }}
                    animate={{ scale: [0, 1.3, 1] }}
                    transition={{ delay: 0.2, duration: 0.5 }}
                  >
                    <Avatar
                      avatarId={winner.avatarId}
                      size={84}
                      className="ring-4 ring-[var(--gold)] shadow-[0_0_36px_rgba(242,193,78,0.55)]"
                    />
                  </motion.div>
                  <h2 className="display mt-2 text-3xl font-black">{t("roundEnd.winner", { name: winner.nickname })}</h2>
                </>
              ) : null}
            </div>

            {me && reactions ? (
              <ReactionMenu disabled={reactions.coolingDown || me.away} onSend={reactions.sendReaction} className="is-row" />
            ) : null}
            <RoundChat players={snapshot.players} selfId={snapshot.self?.id} canSend={Boolean(me && !me.away)} send={send} />
          </div>

          <div className="result-standings">
            <div className="mb-2 flex justify-between text-xs font-bold uppercase tracking-[0.14em] text-[var(--muted)]">
              <span>{t("roundEnd.player")}</span>
              <span>{showLastStand ? t("roundEnd.place") : t("roundEnd.score")}</span>
            </div>
            <div className="standing-list">
              {showLastStand
                ? lastStandRows!.map(({ player, placement }, index) => (
                    <StandingRow
                      key={player.id}
                      player={player}
                      index={index}
                      rowClass={
                        player.id === winner?.id ? "bg-[var(--gold)]/20 font-black" : placement.isLoser ? "bg-red-950/45" : "bg-black/20"
                      }
                      marked={player.id === winner?.id}
                      trailing={
                        <span className={placement.isLoser ? "font-black text-red-200" : "tabular-nums"}>
                          {placement.isLoser ? t("roundEnd.lost") : t("roundEnd.placement", { rank: placement.rank })}
                        </span>
                      }
                    />
                  ))
                : winningTeam !== undefined
                  ? teamGroups.map(({ team, players }, groupIndex) => (
                      <section key={team} className={groupIndex > 0 ? "mt-2" : ""} aria-label={t("teams.name", { team: teamLetter(team) })}>
                        <h3 className="mb-1.5 flex items-center gap-2 px-1 text-left text-sm font-black">
                          <TeamBadge team={team} decorative />
                          {t("teams.name", { team: teamLetter(team) })}
                          {team === winningTeam ? <WinnerMark /> : null}
                        </h3>
                        <div className="grid gap-1.5">
                          {players.map((player, index) => (
                            <StandingRow
                              key={player.id}
                              player={player}
                              index={groupIndex * 2 + index}
                              rowClass={team === winningTeam ? "bg-[var(--gold)]/20 font-black" : "bg-black/20"}
                              trailing={<span className="tabular-nums">{player.score}</span>}
                            />
                          ))}
                        </div>
                      </section>
                    ))
                  : ranked.map((player, index) => (
                      <StandingRow
                        key={player.id}
                        player={player}
                        index={index}
                        rowClass={player.id === winner?.id ? "bg-[var(--gold)]/20 font-black" : "bg-black/20"}
                        marked={player.id === winner?.id}
                        trailing={<span className="tabular-nums">{player.score}</span>}
                      />
                    ))}
            </div>
          </div>

          {roundScore && !showLastStand ? (
            <motion.div
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: 0.45 }}
              className="result-breakdown text-left"
            >
              <p className="display text-center text-lg font-black text-[var(--gold)]">
                {t("roundEnd.earnedThisRound", { points: roundScore.total })}
              </p>
              <p className="mb-2 mt-0.5 text-center text-[11px] font-bold uppercase tracking-[0.14em] text-[var(--muted)]">
                {t("roundEnd.fromOpponents")}
              </p>
              <div className="grid gap-1.5">
                {scoredHands?.map((entry) => {
                  const player = playerById.get(entry.playerId);
                  if (!player) return null;
                  return (
                    <div key={entry.playerId} className="flex items-center justify-between gap-2 rounded-lg bg-black/20 px-3 py-1.5">
                      <span className="flex min-w-0 items-center gap-2 truncate">
                        <Avatar avatarId={player.avatarId} size={20} />
                        <span className="truncate">{player.nickname}</span>
                      </span>
                      <span className="flex shrink-0 items-center gap-2 text-xs">
                        <span className="text-[var(--muted)]">{t("roundEnd.cardsLeft", { count: entry.cardCount })}</span>
                        <span className="tabular-nums font-black text-[var(--gold)]">+{entry.handValue}</span>
                      </span>
                    </div>
                  );
                })}
              </div>
              <p className="mt-2.5 text-center text-[11px] leading-relaxed text-[var(--muted)]">
                {t(scoringRuleKey)}
                <br />
                {t(winningTeam !== undefined ? "roundEnd.scoringRuleNoteTeams" : "roundEnd.scoringRuleNote")}
              </p>
            </motion.div>
          ) : null}
        </div>

        <div className="round-end-actions">
          {snapshot.phase === "roundEnd" ? (
            me?.isHost || successor ? (
              <button
                className="button !min-h-12"
                onClick={() => {
                  if (pairMissing) send("room.updateSettings", { teamsEnabled: false });
                  send("game.start");
                }}
              >
                {t(pairMissing ? "roundEnd.nextRoundWithoutTeams" : successor ? "roundEnd.startAsHost" : "roundEnd.nextRound")}
              </button>
            ) : (
              <p className="text-sm text-[var(--muted)]">
                {hostOffline ? t("roundEnd.hostOffline") : isPlayer ? t("roundEnd.waitingHost") :
                  snapshot.self?.role === "waiting" ? t("roundEnd.waitingPlayer") : t("roundEnd.spectatorOnly")}
              </p>
            )
          ) : null}

          <button
            className={snapshot.phase === "gameEnd" ? "button !min-h-12" : "button secondary !min-h-12 text-sm"}
            onClick={onLeave}
          >
            {t("roundEnd.leave")}
          </button>
        </div>
      </motion.div>
    </motion.div>
  );
}

function WinnerMark() {
  return <Trophy size={16} aria-hidden="true" className="flex-shrink-0 text-[var(--gold)]" />;
}

function StandingRow({
  player,
  index,
  rowClass,
  marked = false,
  trailing
}: {
  player: PublicPlayer;
  index: number;
  rowClass: string;
  marked?: boolean;
  trailing: ReactNode;
}) {
  return (
    <motion.div
      initial={{ opacity: 0, x: -16 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ delay: 0.25 + index * 0.08 }}
      className={`standing-row flex items-center justify-between rounded-lg ${rowClass}`}
    >
      <span className="flex items-center gap-2 truncate">
        <Avatar avatarId={player.avatarId} size={24} className={player.chaosBusted ? "busted-avatar" : ""} />
        <span className="truncate">{player.nickname}</span>
        {marked ? <WinnerMark /> : null}
        <ReactionBubble playerId={player.id} className="is-inline" />
      </span>
      {trailing}
    </motion.div>
  );
}

function Confetti() {
  const { tier } = useGraphicsPreset();
  const reduceMotion = useReducedMotion();
  const [falling, setFalling] = useState(true);

  useEffect(() => {
    const id = window.setTimeout(() => setFalling(false), CONFETTI_MS);
    return () => window.clearTimeout(id);
  }, []);

  if (!falling || reduceMotion || tier === "low") {
    return null;
  }

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden" aria-hidden="true" data-testid="confetti">
      {CONFETTI_PIECES.map((style, index) => (
        <span key={index} className="confetti-piece" style={style} />
      ))}
    </div>
  );
}
