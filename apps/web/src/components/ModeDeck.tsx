import { useState } from "react";
import { Check, Dices, Layers, Rotate3D } from "lucide-react";
import { useTranslations } from "next-intl";
import { MODE_IDS, type ModeId } from "@congcard/shared/protocol";
import { asset } from "@/lib/asset";

export const modeTitle = {
  standard: "modeStandard",
  zeroSeven: "modeZeroSeven",
  flip: "modeFlip",
  chaos: "modeChaos"
} as const satisfies Record<ModeId, string>;

interface ModeDeckProps {
  mode: ModeId;
  canChoose: boolean;
  onChoose: (mode: ModeId) => void;
}

export function ModeDeck({ mode, canChoose, onChoose }: ModeDeckProps) {
  const t = useTranslations("lobby");
  const [back, setBack] = useState<ModeId | null>(null);

  function choose(next: ModeId) {
    setBack(null);
    if (canChoose && next !== mode) onChoose(next);
  }

  function shuffle() {
    const choices = MODE_IDS.filter((id) => id !== mode);
    choose(choices[Math.floor(Math.random() * choices.length)]!);
  }

  return (
    <section className="mode-deck" aria-labelledby="mode-heading">
      <div className="mode-heading">
        <h2 id="mode-heading" className="lobby-title">{t("gameMode")}</h2>
        {canChoose ? (
          <button type="button" className="mode-random" onClick={shuffle}>
            <Dices size={18} aria-hidden="true" /> {t("randomMode")}
          </button>
        ) : null}
      </div>
      <div className="mode-lineup">
        {MODE_IDS.map((id) => {
          const selected = mode === id;
          const flipped = back === id;
          const name = t(modeTitle[id]);
          const count = id === "chaos" ? 10 : 7;
          return (
            <div className="mode-slot" key={id} data-mode={id} data-active={selected} data-flipped={flipped}>
              <button
                type="button"
                className="mode-choice"
                aria-label={name}
                aria-pressed={selected}
                aria-describedby={flipped ? `mode-rule-${id}` : `mode-count-${id}`}
                disabled={!canChoose}
                onClick={() => choose(id)}
              >
                <span className="mode-sides">
                  <span className="mode-face mode-front" aria-hidden={flipped}>
                    <span className="mode-count" id={`mode-count-${id}`}>
                      <Layers size={14} aria-hidden="true" /> {t("startingCards", { count })}
                    </span>
                    <img src={asset(`/table/mode-${id}.webp`)} alt="" width="440" height="440" draggable={false} />
                    <strong>{name}</strong>
                  </span>
                  <span className="mode-face mode-back" aria-hidden={!flipped}>
                    <strong>{name}</strong>
                    <span id={`mode-rule-${id}`}>{t(`modeRules.${id}`)}</span>
                  </span>
                </span>
                {selected ? <span className="mode-check"><Check size={16} strokeWidth={3} aria-hidden="true" /></span> : null}
              </button>
              <button
                type="button"
                className="mode-flip"
                aria-label={t(flipped ? "showFront" : "showRules", { mode: name })}
                aria-expanded={flipped}
                aria-controls={`mode-rule-${id}`}
                onClick={() => setBack(flipped ? null : id)}
              >
                <Rotate3D size={16} aria-hidden="true" />
                {t(flipped ? "modeFront" : "modeBack")}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
