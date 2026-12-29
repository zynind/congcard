"use client";

import { memo } from "react";
import { useRoomStore } from "@/lib/store";

const PING_COLOR = (ping: number) =>
  ping < 100 ? "text-green-300" :
  ping < 200 ? "text-yellow-300" :
               "text-red-300";

export const PingBadge = memo(function PingBadge({
  ping = 0,
  playerId,
  self = false
}: {
  ping?: number;
  playerId?: string;
  self?: boolean;
}) {
  const livePing = useRoomStore((state) => {
    const seatPing = playerId ? state.pings[playerId] : undefined;
    if (seatPing && seatPing > 0) return seatPing;
    return self ? state.selfPing : seatPing;
  });
  const value = livePing && livePing > 0 ? livePing : ping;
  if (value <= 0) return null;
  return (
    <span title={`${value} ms`} className={`ping-badge ml-1 shrink-0 text-[10px] font-bold tabular-nums ${PING_COLOR(value)}`}>
      {value}ms
    </span>
  );
});
