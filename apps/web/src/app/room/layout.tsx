import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { preconnect } from "react-dom";
import { RoomMotion } from "@/components/RoomMotion";
import { API_BASE_URL } from "@/lib/config";
import "@/styles/lobby.css";
import "@/styles/gameplay-shell.css";
import "@/styles/room-board.css";
import "@/styles/table3d.css";

export default async function RoomLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // The game server is another origin; its handshake can run while the scripts load.
  preconnect(API_BASE_URL, { crossOrigin: "anonymous" });
  return (
    <NextIntlClientProvider messages={await getMessages()}>
      <RoomMotion>{children}</RoomMotion>
    </NextIntlClientProvider>
  );
}
