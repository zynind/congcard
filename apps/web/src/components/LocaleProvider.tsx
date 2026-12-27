"use client";

import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import { DEFAULT_LOCALE, readLocale, saveLocale, type Locale } from "@/i18n/locale";

interface LocaleContextValue {
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

const LocaleContext = createContext<LocaleContextValue>({ locale: DEFAULT_LOCALE, setLocale: () => {} });

export function useLocaleChoice(): LocaleContextValue {
  return useContext(LocaleContext);
}

/**
 * Holds the language. Both languages are on the page, so switching only changes the texts: nothing is
 * loaded or mounted again. That matters in a room, because unmounting it leaves the game.
 */
export function LocaleProvider({ messages, children }: { messages: Record<Locale, AbstractIntlMessages>; children: ReactNode }) {
  // Null until the browser has read the cookie: the first render has to match the built page.
  const [chosen, setChosen] = useState<Locale | null>(null);
  const locale = chosen ?? DEFAULT_LOCALE;

  useLayoutEffect(() => setChosen(readLocale()), []);

  useLayoutEffect(() => {
    if (!chosen) return;
    document.documentElement.lang = chosen;
    document.documentElement.removeAttribute("data-locale-pending");
  }, [chosen]);

  const setLocale = useCallback((next: Locale) => {
    saveLocale(next);
    setChosen(next);
  }, []);
  const value = useMemo(() => ({ locale, setLocale }), [locale, setLocale]);

  return (
    <LocaleContext.Provider value={value}>
      {/* No text shows a date. Without a time zone the build would take that of its machine and warn. */}
      <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone="UTC">
        {children}
      </NextIntlClientProvider>
    </LocaleContext.Provider>
  );
}
