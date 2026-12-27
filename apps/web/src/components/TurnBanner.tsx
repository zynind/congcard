"use client";

import { useEffect } from "react";
import { AnimatePresence, m as motion, useReducedMotion } from "framer-motion";
import { useTranslations } from "next-intl";
import { isEffectBlocking } from "@/lib/rules";
import { selectBoardSnapshot, useRoomStore } from "@/lib/store";

export function TurnBanner() {
  const t = useTranslations();
  const reduced = useReducedMotion();
  const events = useRoomStore((state) => state.events);
  const snapshot = useRoomStore(selectBoardSnapshot);
  const dismissEvent = useRoomStore((state) => state.dismissEvent);
  const myTurn = Boolean(snapshot?.self && snapshot.currentPlayerId === snapshot.self.id);
  const turnEvents = events.filter((event) => event.type === "yourTurn");
  const newest = turnEvents.at(-1);
  const turnEvent = snapshot && myTurn && !isEffectBlocking(snapshot) ? newest : undefined;

  // An unseen announcement must not wait for the next turn and play twice then.
  useEffect(() => {
    for (const event of turnEvents) {
      if (!myTurn || event !== newest) dismissEvent(event.id);
    }
  }, [dismissEvent, myTurn, newest, turnEvents]);

  useEffect(() => {
    if (!turnEvent) {
      return undefined;
    }

    const id = window.setTimeout(() => dismissEvent(turnEvent.id), 2000);
    return () => window.clearTimeout(id);
  }, [turnEvent, dismissEvent]);

  return (
    <AnimatePresence>
      {turnEvent ? (
        <motion.div
          role="status"
          key={turnEvent.id}
          className="turn-banner"
          initial={{ opacity: 0, y: reduced ? 0 : 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
        >
          {t("events.yourTurn")}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
