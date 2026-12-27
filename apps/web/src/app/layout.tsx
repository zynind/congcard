import type { CSSProperties } from "react";
import type { Metadata } from "next";
import { Fredoka, Nunito } from "next/font/google";
import { AnimationProvider } from "@/components/AnimationProvider";
import { LocaleProvider } from "@/components/LocaleProvider";
import { UiSoundLayer } from "@/components/UiSoundLayer";
import { DEFAULT_LOCALE, LOCALE_SCRIPT } from "@/i18n/locale";
import { asset } from "@/lib/asset";
import en from "../../messages/en.json";
import id from "../../messages/id.json";
import "./globals.css";

const fontDisplay = Fredoka({
  subsets: ["latin"],
  variable: "--font-display"
});

const fontBody = Nunito({
  subsets: ["latin"],
  variable: "--font-body"
});

export const metadata: Metadata = {
  title: "CongCard",
  description: "CongCard, a confident real-time multiplayer card game for private rooms.",
  icons: {
    icon: asset("/icon.svg")
  }
};

/** Style sheets cannot call asset(), so they get these pictures as variables. */
const PICTURES = {
  "--crest": `url("${asset("/table/crest.svg")}")`,
  "--deck": `url("${asset("/table/deck.webp")}")`
} as CSSProperties;

/** The room layout adds the rest; the landing page needs a tenth of the texts. */
const landingTexts = ({ common, landing, language, avatars }: typeof en) => ({ common, landing, language, avatars });
const LANDING_MESSAGES = { en: landingTexts(en), id: landingTexts(id) };

export default function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  // LOCALE_SCRIPT changes the attributes of <html> before React starts.
  return (
    <html lang={DEFAULT_LOCALE} style={PICTURES} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: LOCALE_SCRIPT }} />
      </head>
      <body className={`${fontDisplay.variable} ${fontBody.variable}`}>
        <LocaleProvider messages={LANDING_MESSAGES}>
          <AnimationProvider>
            <UiSoundLayer />
            {children}
          </AnimationProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
