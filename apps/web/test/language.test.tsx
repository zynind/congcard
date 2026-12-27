import { act, fireEvent, render, screen } from "@testing-library/react";
import { useEffect, useState } from "react";
import { hydrateRoot } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { useTranslations } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LanguageToggle } from "@/components/LanguageToggle";
import { LocaleProvider } from "@/components/LocaleProvider";
import { RoomTexts } from "@/components/RoomTexts";
import { LOCALE_SCRIPT, readLocale } from "@/i18n/locale";
import en from "../messages/en.json";
import id from "../messages/id.json";

const root = document.documentElement;
const setCookie = (value: string) => {
  document.cookie = `NEXT_LOCALE=${value}; path=/`;
};

beforeEach(() => {
  document.cookie = "NEXT_LOCALE=; path=/; max-age=0";
  root.lang = "en";
  root.removeAttribute("data-locale-pending");
});

const mounts = vi.fn();
const leaves = vi.fn();

/** Leaves the game when it unmounts, like the real room. */
function Room() {
  const t = useTranslations();
  const [typed, setTyped] = useState("");
  useEffect(() => {
    mounts();
    return leaves;
  }, []);
  return (
    <>
      <p>{t("room.leave")}</p>
      <input aria-label="chat" value={typed} onChange={(event) => setTyped(event.target.value)} />
    </>
  );
}

const app = (
  <LocaleProvider messages={{ en, id }}>
    <LanguageToggle />
    <RoomTexts>
      <Room />
    </RoomTexts>
  </LocaleProvider>
);

describe("language", () => {
  it("switches the texts without mounting the room again", () => {
    mounts.mockClear();
    leaves.mockClear();
    render(app);
    fireEvent.change(screen.getByLabelText("chat"), { target: { value: "half a message" } });

    fireEvent.click(screen.getByRole("button", { name: "ID" }));
    expect(screen.getByText(id.room.leave)).toBeInTheDocument();
    expect(root.lang).toBe("id");
    expect(readLocale()).toBe("id");
    expect(screen.getByRole("button", { name: "ID" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "EN" }));
    expect(screen.getByText(en.room.leave)).toBeInTheDocument();
    expect(readLocale()).toBe("en");
    expect(screen.getByLabelText("chat")).toHaveValue("half a message");
    expect(mounts).toHaveBeenCalledTimes(1);
    expect(leaves).not.toHaveBeenCalled();
  });

  it("takes over the built page and shows it in the saved language", async () => {
    setCookie("id");
    const box = document.body.appendChild(document.createElement("div"));
    box.innerHTML = renderToString(app);
    expect(box).toHaveTextContent(en.room.leave);
    root.setAttribute("data-locale-pending", "");

    const problems = vi.fn();
    const page = await act(async () => hydrateRoot(box, app, { onRecoverableError: problems }));
    expect(box).toHaveTextContent(id.room.leave);
    expect(root.lang).toBe("id");
    expect(root).not.toHaveAttribute("data-locale-pending");
    expect(problems).not.toHaveBeenCalled();
    act(() => page.unmount());
    box.remove();
  });

  it("hides the page before the first paint only when its language is not the built one", () => {
    vi.useFakeTimers();
    const run = () => new Function(LOCALE_SCRIPT)();
    for (const value of ["en", "fr", "", "idx"]) {
      setCookie(value);
      run();
      expect(root, value).not.toHaveAttribute("data-locale-pending");
      expect(readLocale(), value).toBe("en");
    }
    document.cookie = "OTHER_NEXT_LOCALE=en; path=/";
    setCookie("id");
    run();
    expect(root).toHaveAttribute("data-locale-pending");
    expect(root.lang).toBe("id");
    // The scripts never came: better the wrong language than no page.
    vi.advanceTimersByTime(4_000);
    expect(root).not.toHaveAttribute("data-locale-pending");
    vi.useRealTimers();
  });
});
