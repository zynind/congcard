import { preconnect } from "react-dom";
import { RoomMotion } from "@/components/RoomMotion";
import { RoomTexts } from "@/components/RoomTexts";
import { API_BASE_URL } from "@/lib/config";
import "@/styles/lobby.css";
import "@/styles/mode-deck.css";
import "@/styles/gameplay-shell.css";
import "@/styles/room-board.css";
import "@/styles/table3d.css";
import "@/styles/play-layout.css";
import "@/styles/peek.css";
import "@/styles/touch-layout.css";
import "@/styles/phone-play.css";

export default function RoomLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  // The game server is another origin; its handshake can run while the scripts load.
  preconnect(API_BASE_URL, { crossOrigin: "anonymous" });
  return (
    <RoomTexts>
      <RoomMotion>{children}</RoomMotion>
    </RoomTexts>
  );
}
