"use client";

import { useEffect, useState } from "react";
import { RefreshCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { hasNewRelease } from "@/lib/release";

const CHECK_MS = 120_000;

/** Only for the landing page and the lobby: a running game must not be interrupted. */
export function NewReleaseNotice() {
  const t = useTranslations("common");
  const [found, setFound] = useState(false);

  useEffect(() => {
    if (found) return;
    let gone = false;
    const check = () => {
      if (document.hidden) return;
      hasNewRelease().then(
        (isNew) => {
          if (isNew && !gone) setFound(true);
        },
        // Offline, or the server is busy: the next check will tell.
        () => undefined
      );
    };
    const timer = window.setInterval(check, CHECK_MS);
    document.addEventListener("visibilitychange", check);
    return () => {
      gone = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [found]);

  if (!found) return null;
  return (
    <div role="status" className="panel mb-3 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
      <span className="font-bold">{t("newVersion")}</span>
      <button type="button" className="button !min-h-9 !px-3 text-sm" onClick={() => window.location.reload()}>
        <RefreshCw size={16} aria-hidden="true" />
        {t("reload")}
      </button>
    </div>
  );
}
