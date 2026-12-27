export const LOCALES = ["id", "en"] as const;
export type Locale = (typeof LOCALES)[number];
/** The language of the built pages. Another language replaces it in the browser. */
export const DEFAULT_LOCALE: Locale = "en";

const COOKIE = "NEXT_LOCALE";
const COOKIE_PATTERN = `(?:^|; )${COOKIE}=(${LOCALES.join("|")})(?:;|$)`;

export function readLocale(): Locale {
  try {
    return (document.cookie.match(COOKIE_PATTERN)?.[1] as Locale | undefined) ?? DEFAULT_LOCALE;
  } catch {
    // Cookies are blocked.
    return DEFAULT_LOCALE;
  }
}

export function saveLocale(locale: Locale): void {
  try {
    document.cookie = `${COOKIE}=${locale}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    // Cookies are blocked: the choice lasts until the page closes.
  }
}

/**
 * Runs before the first paint. The page is built in the default language, so a player with another one
 * would see it flash. `data-locale-pending` hides the page until LocaleProvider has put the right texts in,
 * or for four seconds if the scripts do not arrive.
 */
export const LOCALE_SCRIPT = `try{var l=document.cookie.match(${JSON.stringify(COOKIE_PATTERN)});if(l&&l[1]!==${JSON.stringify(DEFAULT_LOCALE)}){var h=document.documentElement;h.lang=l[1];h.setAttribute("data-locale-pending","");setTimeout(function(){h.removeAttribute("data-locale-pending")},4000)}}catch(e){}`;
