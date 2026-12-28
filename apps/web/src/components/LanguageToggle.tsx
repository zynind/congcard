"use client";

import { useTranslations } from "next-intl";
import { useLocaleChoice } from "./LocaleProvider";

const OPTIONS = [
  { value: "id", key: "id" },
  { value: "en", key: "en" }
] as const;

export function LanguageToggle() {
  const t = useTranslations("language");
  const { locale, setLocale } = useLocaleChoice();

  return (
    <div
      className="language-choice flex overflow-hidden rounded-full border border-[var(--line)] text-xs font-black"
      role="group"
      aria-label={t("label")}
    >
      {OPTIONS.map((option) => {
        const active = locale === option.value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => setLocale(option.value)}
            className={`px-3 py-1.5 uppercase transition-colors ${
              active ? "bg-[var(--gold)] text-black" : "text-[var(--muted)] hover:text-[var(--text)]"
            }`}
          >
            {t(option.key)}
          </button>
        );
      })}
    </div>
  );
}
