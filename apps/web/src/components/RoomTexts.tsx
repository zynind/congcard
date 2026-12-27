"use client";

import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import en from "../../messages/en.json";
import id from "../../messages/id.json";
import { useLocaleChoice } from "./LocaleProvider";

const MESSAGES = { en, id };

/** All texts of a room. The landing page needs a tenth of them, so they load with the room. */
export function RoomTexts({ children }: { children: ReactNode }) {
  const { locale } = useLocaleChoice();
  return (
    <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
      {children}
    </NextIntlClientProvider>
  );
}
