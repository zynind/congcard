import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NewReleaseNotice } from "@/components/NewReleaseNotice";
import { asset } from "@/lib/asset";
import { hasNewRelease, reloadForMissingPart } from "@/lib/release";
import en from "../messages/en.json";

const page = (...files: string[]) =>
  `<html><head><link rel="stylesheet" href="/_next/static/chunks/a.css"><script src="/cdn-cgi/speed.js"></script></head>
  <body>${files.map((file) => `<script src="/_next/static/chunks/${file}" async></script>`).join("")}</body></html>`;

const server = vi.fn<(url: string) => Promise<Response>>();
const answer = (html: string, status = 200) => server.mockImplementation(async () => new Response(html, { status }));

beforeEach(() => {
  document.head.innerHTML = '<link rel="stylesheet" href="/_next/static/chunks/a.css"><script src="/_next/static/chunks/a.js"></script>';
  vi.stubGlobal("fetch", server);
  // jsdom does not have it.
  performance.getEntriesByType = () => [{ name: "https://game.example/room/ABC234" } as PerformanceEntry];
});

afterEach(() => {
  document.head.innerHTML = "";
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("files with fixed names", () => {
  it("get a version that changes with their contents", () => {
    expect(asset("/audio/gag-cat.mp3")).toBe("/audio/gag-cat.mp3");
    vi.stubEnv("ASSET_VERSION", "12ab34cd");
    expect(asset("/audio/gag-cat.mp3")).toBe("/audio/gag-cat.mp3?v=12ab34cd");
  });

  it("are never named without asset(), or players keep the old file for hours", () => {
    const folders = readdirSync("public").join("|");
    const bare = new RegExp(`(?<!asset\\()["'\`(]/(?:${folders})/`);
    const found = readdirSync("src", { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.(tsx?|css)$/.test(entry.name))
      .map((entry) => path.join(entry.parentPath, entry.name))
      .filter((file) => bare.test(readFileSync(file, "utf8")));
    expect(found).toEqual([]);
  });
});

describe("a new release", () => {
  it("counts only when the scripts or styles differ", async () => {
    answer(page("a.js"));
    expect(await hasNewRelease()).toBe(false);
    expect(server.mock.calls[0]![0]).toBe("https://game.example/room/ABC234");
    answer(page("a.js", "b.js"));
    expect(await hasNewRelease()).toBe(true);
    answer(page("b.js"), 503);
    expect(await hasNewRelease()).toBe(false);
  });

  it("is announced when the player comes back to the tab, and not before", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    // A tab in jsdom is always hidden, and a hidden tab does not ask.
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    answer(page("a.js"));
    render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <NewReleaseNotice />
      </NextIntlClientProvider>
    );
    await act(() => vi.advanceTimersByTimeAsync(125_000));
    expect(server).not.toHaveBeenCalled();
    hidden.mockReturnValue(false);
    await act(() => vi.advanceTimersByTimeAsync(120_000));
    expect(server).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("status")).toBeNull();

    answer(page("b.js"));
    await act(async () => {
      fireEvent(document, new Event("visibilitychange"));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByRole("status")).toHaveTextContent(en.common.newVersion);
    // It stays, and nothing is asked again.
    server.mockClear();
    await act(() => vi.advanceTimersByTimeAsync(500_000));
    expect(server).not.toHaveBeenCalled();
  });
});

describe("a part that did not load", () => {
  // jsdom cannot reload; e2e/new-release.spec.ts sees it happen.
  it("waits for the page to reload the first time, and then reports the error", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new Error("Failed to load chunk");
    const settled = vi.fn();
    void reloadForMissingPart(error).then(settled, settled);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).not.toHaveBeenCalled();
    await expect(reloadForMissingPart(error)).rejects.toBe(error);
  });

  it("reports the error at once when it could not stop reloading", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("denied");
    });
    const error = new Error("Failed to load chunk");
    await expect(reloadForMissingPart(error)).rejects.toBe(error);
  });
});
