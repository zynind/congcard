import { memo } from "react";
import type { Card, CardValue, Color, FlipSide, VisibleCardFace } from "@congcard/shared/protocol";
import { rememberCardRect } from "@/lib/anchors";
import { asset } from "@/lib/asset";
import { MEME_ART_SRC } from "@/lib/cardMeta";
import { cardText, isMemeValue, isSpecialValue } from "@/lib/rules";

interface CardViewProps {
  card?: Card | VisibleCardFace;
  hidden?: boolean;
  small?: boolean;
  micro?: boolean;
  playable?: boolean;
  dimmed?: boolean;
  disabled?: boolean;
  onClick?: () => void;
  onPlayCard?: (card: Card) => void;
}

type DisplayCard = Pick<Card, "color" | "value"> & { side?: FlipSide };

const SPRITE = asset("/sprites/card-icons.svg");

const ACTION_ICONS: Record<string, string> = {
  skip: "icon-skip",
  reverse: "icon-reverse",
  draw2: "icon-draw2",
  draw5: "icon-draw5",
  flip: "icon-flip"
};

const DRAW_AMOUNTS: Partial<Record<CardValue, "+1" | "+2" | "+3" | "+4" | "+5">> = {
  draw1: "+1",
  draw2: "+2",
  draw5: "+5",
  wild2: "+2",
  wild3: "+3",
  wild4: "+4"
};

const FALLBACK_SPECIAL_ICONS: Record<string, string> = {
  vote: "icon-meme-vote",
  chaosCard: "icon-meme-chaos",
  mirror: "icon-meme-mirror",
  pandemic: "icon-meme-pandemic",
  magnet: "icon-meme-magnet",
  jackpot: "icon-meme-jackpot",
  roulette: "icon-meme-roulette",
  mime: "icon-meme-mime"
};

export const CardView = memo(function CardView({
  card,
  hidden,
  small,
  micro,
  playable,
  dimmed,
  disabled,
  onClick,
  onPlayCard
}: CardViewProps) {
  const compact = Boolean(small || micro);
  const sizeClass = micro ? "card-micro" : compact ? "card-small" : "card-normal";
  if (hidden || !card) {
    return <div className={`card-face ${sizeClass} card-back`} aria-label="Hidden card" />;
  }

  const isWild = !card.color;
  const isSpecial = isWild && isSpecialValue(card.value);
  const isMeme = isMemeValue(card.value);
  const amount = DRAW_AMOUNTS[card.value] ?? null;
  const label = cardText(card);

  const className = [
    "card-face",
    sizeClass,
    playable ? "playable" : "",
    dimmed ? "dimmed" : "",
    card.side ? `card-side-${card.side}` : "card-side-light",
    card.color ? (isMeme ? `card-${card.color} card-meme-color` : `card-${card.color}`) : isSpecial ? "card-special" : "card-wild",
    !card.color && card.side === "dark" && !isSpecial ? "card-wild-dark-ink" : ""
  ]
    .filter(Boolean)
    .join(" ");

  const content = (
    <>
      {playable ? <span className="card-shine" aria-hidden="true" /> : null}
      <CornerIndex card={card} amount={amount} position="tl" />
      <CornerIndex card={card} amount={amount} position="br" />

      <div className="absolute inset-0 z-[5] grid place-items-center">
        <div className={`cartouche ${compact ? "cartouche-sm" : ""}`}>
          {isSpecial || (isMeme && card.color) ? (
            <SpecialBadge value={card.value} compact={compact} />
          ) : isWild ? (
            <WildBadge value={card.value} amount={amount} dark={card.side === "dark"} />
          ) : card.value === "draw1" || card.value === "draw2" || card.value === "draw5" ? (
            <div className="card-draw-glyph relative w-full text-center">
              <span className="absolute left-1/2 top-0 -translate-x-1/2">
                <ActionGlyph value={card.value === "draw5" ? "draw5" : "draw2"} />
              </span>
              <span className="absolute bottom-0 left-1/2 -translate-x-1/2">
                <DrawAmountLabel amount={amount ?? "+1"} />
              </span>
            </div>
          ) : typeof card.value === "string" ? (
            <ActionGlyph value={card.value} />
          ) : (
            <div className="grid place-items-center gap-1 text-center">
              <ColorSymbol color={card.color} />
              <span
                className="card-center-number font-black uppercase leading-none"
                style={{ textShadow: "0 1px 0 rgba(0,0,0,0.45), 0 0 10px rgba(0,0,0,0.35)" }}
              >
                {label}
              </span>
            </div>
          )}
        </div>
      </div>
    </>
  );

  const interactive = Boolean(onClick || onPlayCard);
  if (!interactive) {
    return (
      <div className={className} aria-label={`${card.color ?? "wild"} ${label}`}>
        {content}
      </div>
    );
  }

  return (
    <button
      className={className}
      disabled={disabled}
      onClick={(event) => {
        if (onPlayCard && "id" in card) {
          rememberCardRect(card.id, event.currentTarget.getBoundingClientRect());
        }
        if (onClick) onClick();
        else onPlayCard?.(card as Card);
      }}
      aria-label={`Play ${card.color ?? "wild"} ${label}`}
    >
      {content}
    </button>
  );
});

function CornerIndex({
  card,
  amount,
  position
}: {
  card: DisplayCard;
  amount: "+1" | "+2" | "+3" | "+4" | "+5" | null;
  position: "tl" | "br";
}) {
  const place = position === "tl" ? "card-corner-tl items-start" : "card-corner-br items-end rotate-180";
  return (
    <div className={`card-corner absolute z-10 flex flex-col gap-0.5 ${place}`}>
      {isMemeValue(card.value) ? (
        <span className="card-corner-icon text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]">✦</span>
      ) : amount ? (
        <DrawAmountLabel amount={amount} corner />
      ) : typeof card.value === "string" ? (
        <ActionGlyph value={card.value} corner />
      ) : (
        <span className="card-corner-number font-black leading-none drop-shadow-[0_1px_2px_rgba(0,0,0,0.6)]">
          {String(card.value)}
        </span>
      )}
    </div>
  );
}

function WildBadge({
  value,
  amount,
  dark = false
}: {
  value: CardValue;
  amount: "+1" | "+2" | "+3" | "+4" | "+5" | null;
  dark?: boolean;
}) {
  return (
    <div className="grid place-items-center gap-1 text-center">
      <svg className="card-wild-badge" viewBox="0 0 64 64" aria-hidden="true">
        <use href={`${SPRITE}#${dark ? "icon-wild-dark" : "icon-wild"}`} />
      </svg>
      {amount ? <DrawAmountLabel amount={amount} /> : null}
      {value === "wildColor" ? <span className="card-wild-color-label">COLOR</span> : null}
    </div>
  );
}

function DrawAmountLabel({ amount, corner }: { amount: "+1" | "+2" | "+3" | "+4" | "+5"; corner?: boolean }) {
  return (
    <span className={`card-draw-label font-black leading-none text-current drop-shadow-[0_2px_4px_rgba(0,0,0,0.55)]${corner ? " corner" : ""}`}>
      {amount}
    </span>
  );
}

function ActionGlyph({ value, corner }: { value: Extract<CardValue, string>; corner?: boolean }) {
  const iconId = ACTION_ICONS[value] ?? "icon-star";
  return (
    <svg viewBox="0 0 48 48" aria-hidden="true" className={`card-action-glyph ${corner ? "corner" : ""} drop-shadow-[0_2px_4px_rgba(0,0,0,0.42)]`}>
      <use href={`${SPRITE}#${iconId}`} />
    </svg>
  );
}

function SpecialBadge({ value, compact }: { value: CardValue; compact?: boolean }) {
  const src = MEME_ART_SRC[String(value)];
  if (!src) {
    const iconId = FALLBACK_SPECIAL_ICONS[String(value)] ?? "icon-star";
    return (
      <div className="grid place-items-center gap-1 text-center">
        <svg className="card-special-icon" viewBox="0 0 64 64" aria-hidden="true">
          <use href={`${SPRITE}#${iconId}`} />
        </svg>
      </div>
    );
  }

  return (
    <div className={`card-meme-badge${compact ? " compact" : ""} with-cutout`}>
      <div className="card-meme-art">
        <img
          className="card-meme-image"
          src={src}
          alt=""
          style={{ objectFit: "contain", objectPosition: "50% 50%" }}
        />
      </div>
    </div>
  );
}

function ColorSymbol({ color }: { color: Color | null }) {
  if (!color) return null;
  const wideClass = color === "blue" ? "wide" : color === "yellow" ? "narrow" : "";
  return (
    <svg className={`card-color-symbol ${wideClass}`} viewBox="0 0 48 48" aria-hidden="true">
      <use href={`${SPRITE}#icon-color-${color}`} />
    </svg>
  );
}
