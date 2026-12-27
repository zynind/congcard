"use client";

import { useEffect, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { roomCodeFromPath } from "@/lib/roomCode";
import { RoomClient } from "./RoomClient";

/** One built page serves every /room/CODE, so the code comes from the address. */
export function RoomFromUrl() {
  const router = useRouter();
  const inUrl = roomCodeFromPath(usePathname());
  // On the way out the address can change before this page is gone. Without a code, the room stays the same.
  const [code, setCode] = useState(inUrl);
  if (inUrl && inUrl !== code) setCode(inUrl);

  useEffect(() => {
    if (!code) router.replace("/");
  }, [code, router]);

  // Another code is another room: the key makes it leave the old one.
  return code ? <RoomClient key={code} code={code} /> : null;
}
