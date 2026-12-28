"use client";

import { memo } from "react";
import { useRoomStore } from "@/lib/store";

const PING_COLOR = (ping: number) =>
  ping < 100 ? "text-green-300" :
  ping < 200 ? "text-yellow-300" :
               "text-red-300";

export const PingBadge = memo(function PingBadge({ ping, playerId }: { ping: number; playerId?: string }) {
  const livePing = useRoomStore((state) => (playerId ? state.pings[playerId] : undefined));
  const value = livePing ?? ping;
  if (value <= 0) return null;
  return (
    <span title={`${value} ms`} className={`ping-badge ml-1 text-[10px] font-bold tabular-nums ${PING_COLOR(value)}`}>
      {value}ms
    </span>
  );
});
