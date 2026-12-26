"use client";

import { useEffect, useRef, useState, type MouseEvent, type PointerEvent } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, m as motion } from "framer-motion";
import { useTranslations } from "next-intl";
import { pointerDevice, pointerPosition } from "@/lib/pointerDevice";
import { useNowAt } from "@/lib/useNow";

interface CallWindow {
  opensAt: number;
  deadline: number;
  callPending?: boolean;
  callResolvesAt?: number;
}

interface CatchTarget extends CallWindow {
  id: string;
  nickname: string;
}

interface UnoButtonProps {
  canCallOne: boolean;
  callWindow?: CallWindow;
  onCallOne: () => void;
  catchTarget?: CatchTarget;
  onCatch: (targetId: string) => void;
  /** Shows the keyboard keys next to the labels. */
  showKeys?: boolean;
}

// Six edge slots the call-to-action can pop into. With a mouse or a finger a
// fresh slot is rolled for every window, so players have to spot the button
// instead of parking their cursor. A trackpad needs several strokes to cross
// the screen, so there the slot nearest to the cursor is used.
const SLOTS = ["right-top", "right-middle", "right-bottom", "left-top", "left-middle", "left-bottom"] as const;
type Slot = (typeof SLOTS)[number];

export function pickSlot(): Slot {
  const at = pointerPosition();
  if (pointerDevice() === "trackpad" && at) {
    const side = at.x < window.innerWidth / 2 ? "left" : "right";
    const third = at.y / Math.max(1, window.innerHeight);
    return `${side}-${third < 1 / 3 ? "top" : third < 2 / 3 ? "middle" : "bottom"}`;
  }
  return SLOTS[Math.floor(Math.random() * SLOTS.length)]!;
}

const RETRY_MS = 600;

/**
 * Acts on the press itself. A click only follows on release, which a tap on a
 * trackpad reports noticeably later than a mouse button.
 */
function usePress(action: () => void) {
  const pressedAt = useRef(-Infinity);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    if (!sent) return undefined;
    // The server may refuse; then the button has to be usable again.
    const id = window.setTimeout(() => setSent(false), RETRY_MS);
    return () => window.clearTimeout(id);
  }, [sent]);

  const press = () => {
    const now = performance.now();
    if (now - pressedAt.current < RETRY_MS) return;
    pressedAt.current = now;
    setSent(true);
    action();
  };
  return {
    sent,
    handlers: {
      onPointerDown: (event: PointerEvent) => {
        if (event.button === 0) press();
      },
      // Keyboard and assistive technology send a click without a pointer press.
      onClick: (_event: MouseEvent) => press()
    }
  };
}

export function UnoButton({ canCallOne, callWindow, onCallOne, catchTarget, onCatch, showKeys = false }: UnoButtonProps) {
  const callPending = Boolean(callWindow?.callPending);
  const callVisibleUntil = Math.max(callWindow?.deadline ?? 0, callWindow?.callResolvesAt ?? 0);
  const catchVisibleUntil = Math.max(catchTarget?.deadline ?? 0, catchTarget?.callResolvesAt ?? 0);
  const now = useNowAt(
    callWindow?.opensAt,
    callWindow?.deadline,
    callWindow ? callVisibleUntil : undefined,
    catchTarget?.opensAt,
    catchTarget ? catchVisibleUntil : undefined
  );
  const callReady = canCallOne && Boolean(callWindow) && !callPending && now >= (callWindow?.opensAt ?? 0) && now <= (callWindow?.deadline ?? 0);
  const catchReady = Boolean(catchTarget) && now >= (catchTarget?.opensAt ?? 0) && now <= catchVisibleUntil;
  const callVisible = canCallOne && Boolean(callWindow) && now <= callVisibleUntil;
  const catchVisible = Boolean(catchTarget) && now <= catchVisibleUntil;

  // Only one of call/catch is ever live for a given client (the One window
  // belongs to exactly one player), so a single shared slot is enough. Key the
  // roll on the window's opensAt so it stays put while visible and re-rolls only
  // when a brand-new window opens.
  const activeKey =
    catchTarget && catchVisible
      ? `catch:${catchTarget.id}:${catchTarget.opensAt}`
      : callVisible && callWindow
        ? `call:${callWindow.opensAt}`
        : null;

  const [slot, setSlot] = useState<Slot>("right-middle");
  const [seenKey, setSeenKey] = useState<string | null>(null);
  if (activeKey && activeKey !== seenKey) {
    // Adjust derived state during render (supported React pattern): the button
    // mounts directly at its slot with no first-frame jump. We never touch the
    // slot when activeKey is null, so the exit animation plays from the same
    // spot the button lived at.
    setSeenKey(activeKey);
    setSlot(pickSlot());
  }

  if (typeof document === "undefined") return null;
  // On the body, not in the board: the board is a clipping, stacked box, where
  // the table tools covered this button and Safari may cut off what hangs over the edge.
  return createPortal(
    <div className="one-action" data-slot={slot}>
      <AnimatePresence>
        {catchTarget && catchVisible ? (
          <CatchButton key={`catch-${catchTarget.id}`} name={catchTarget.nickname} ready={catchReady} showKeys={showKeys} onPress={() => onCatch(catchTarget.id)} />
        ) : null}
      </AnimatePresence>
      <AnimatePresence>
        {callVisible && callWindow ? (
          <CallButton key="one" ready={callReady} pending={callPending} showKeys={showKeys} onPress={onCallOne} />
        ) : null}
      </AnimatePresence>
    </div>,
    document.body
  );
}

// Neither button fades in: it must be readable from its first frame even when
// a throttled browser holds the animation back.
function CatchButton({ name, ready, showKeys, onPress }: { name: string; ready: boolean; showKeys: boolean; onPress: () => void }) {
  const t = useTranslations();
  const { sent, handlers } = usePress(onPress);
  return (
    <motion.button
      type="button"
      initial={{ scale: 0.7 }}
      animate={{ scale: 1 }}
      exit={{ scale: 0, opacity: 0 }}
      transition={{ type: "spring", stiffness: 520, damping: 20 }}
      className={`one-action-catch display ${ready ? "pulse-red urgent-action" : ""}`}
      data-sent={sent || undefined}
      disabled={!ready}
      aria-keyshortcuts="C"
      {...handlers}
    >
      <span aria-hidden="true">!</span>
      {t("board.catch", { name })}
      {showKeys ? <kbd aria-hidden="true">C</kbd> : null}
    </motion.button>
  );
}

function CallButton({ ready, pending, showKeys, onPress }: { ready: boolean; pending: boolean; showKeys: boolean; onPress: () => void }) {
  const t = useTranslations();
  const { sent, handlers } = usePress(onPress);
  return (
    <motion.button
      type="button"
      initial={{ scale: 0.7, rotate: -12 }}
      animate={{ scale: 1, rotate: 0 }}
      exit={{ scale: 0, opacity: 0 }}
      transition={{ type: "spring", stiffness: 420, damping: 18 }}
      className={`one-action-call display ${ready ? "pulse-gold urgent-action" : ""}`}
      data-sent={sent || undefined}
      disabled={!ready}
      aria-keyshortcuts="O"
      {...handlers}
    >
      <span>{pending || sent ? t("board.calling") : t("board.one")}</span>
      {showKeys ? <kbd aria-hidden="true">O</kbd> : null}
    </motion.button>
  );
}
