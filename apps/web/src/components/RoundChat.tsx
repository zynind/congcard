"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { SendHorizontal } from "lucide-react";
import { CHAT_COOLDOWN_MS, CHAT_MAX_LENGTH, normalizeChatText, type PublicPlayer } from "@congcard/shared/protocol";
import { useRoomStore } from "@/lib/store";
import { Avatar } from "./Avatar";

/** Free text between rounds. The server cleans and limits it again; React renders it as plain text. */
export function RoundChat({
  players,
  selfId,
  canSend,
  send
}: {
  players: PublicPlayer[];
  selfId?: string;
  canSend: boolean;
  send: (type: string, payload?: unknown) => void;
}) {
  const t = useTranslations("chat");
  const messages = useRoomStore((state) => state.chat);
  const [draft, setDraft] = useState("");
  const [cooling, setCooling] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);
  const left = CHAT_MAX_LENGTH - [...draft].length;

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
  }, [messages]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const text = normalizeChatText(draft);
    if (!text || cooling) return;
    send("chat.send", { text });
    setDraft("");
    setCooling(true);
    timer.current = window.setTimeout(() => setCooling(false), CHAT_COOLDOWN_MS);
  }

  return (
    <div className="round-chat" role="group" aria-label={t("title")}>
      <div ref={listRef} className="round-chat-list thin-scroll" role="log" aria-live="polite">
        {messages.length === 0 ? <p className="round-chat-empty">{t("empty")}</p> : null}
        {messages.map((message) => {
          const author = players.find((player) => player.id === message.playerId);
          return (
            <div key={message.id} className={`round-chat-line ${message.playerId === selfId ? "is-self" : ""}`}>
              {author ? <Avatar avatarId={author.avatarId} size={22} /> : null}
              <p>
                <strong>{message.nickname}</strong> <span>{message.text}</span>
              </p>
            </div>
          );
        })}
      </div>
      {canSend ? (
        <form className="round-chat-form" onSubmit={submit}>
          <input
            className="field"
            value={draft}
            onChange={(event) => setDraft([...event.target.value].slice(0, CHAT_MAX_LENGTH).join(""))}
            placeholder={t("placeholder")}
            aria-label={t("placeholder")}
            enterKeyHint="send"
            autoComplete="off"
          />
          <span className="round-chat-count" data-low={left <= 15 || undefined} aria-label={t("remaining", { count: left })}>
            {left}
          </span>
          <button className="button" type="submit" disabled={cooling || !normalizeChatText(draft)} aria-label={t("send")}>
            <SendHorizontal size={18} aria-hidden="true" />
          </button>
        </form>
      ) : null}
    </div>
  );
}
