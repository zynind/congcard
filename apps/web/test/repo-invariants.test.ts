import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { AVATARS, COLORS, DARK_COLORS, EMOTE_IDS, LIGHT_COLORS, MODE_IDS } from "@congcard/shared/protocol";
import en from "../messages/en.json";
import id from "../messages/id.json";

const WEB_ROOT = process.cwd();
const REPO_ROOT = resolve(WEB_ROOT, "..", "..");
const SRC_ROOT = join(WEB_ROOT, "src");
const SERVER_SRC = join(REPO_ROOT, "apps", "server-rs", "src");

function walkFiles(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function extractRustNamesMacro(source: string, enumName: string): string[] {
  const re = new RegExp(`names!\\([\\s\\S]*?\\b${enumName}\\s*\\{([\\s\\S]*?)\\}\\s*\\)`, "m");
  const match = re.exec(source);
  if (!match) throw new Error(`Could not find names!(${enumName} { ... }) in types.rs`);
  return [...match[1]!.matchAll(/=\s*"([^"]+)"/g)].map((m) => m[1]!);
}

describe("executable repository invariants (replacing prose rules)", () => {
  const webSourceFiles = walkFiles(SRC_ROOT, [".ts", ".tsx"]);

  it("keeps Zod and packages/shared/src/schemas.ts out of the web client bundle", () => {
    const violations: string[] = [];
    for (const file of webSourceFiles) {
      const content = readFileSync(file, "utf8");
      const rel = relative(WEB_ROOT, file);
      // Disallow direct zod or schemas imports anywhere in apps/web/src.
      if (/from\s+["'](?:zod|@congcard\/shared\/schemas|\.\..*schemas)["']/.test(content)) {
        violations.push(`${rel}: imports zod or schemas`);
      }
      // Disallow non-type value imports from the @congcard/shared barrel (which re-exports schemas.ts).
      for (const line of content.split(/\r?\n/)) {
        if (/^\s*import\s+(?!type\b)/.test(line) && /from\s+["']@congcard\/shared["']/.test(line)) {
          violations.push(`${rel}: runtime barrel import "${line.trim()}" (use @congcard/shared/protocol)`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("preserves static export constraints (no server-only APIs, route handlers, or server actions)", () => {
    const violations: string[] = [];
    for (const file of webSourceFiles) {
      const rel = relative(WEB_ROOT, file);
      if (/[\\/]route\.tsx?$/.test(file)) {
        violations.push(`${rel}: Next.js route handler breaks static export`);
      }
      const content = readFileSync(file, "utf8");
      if (/from\s+["'](?:next\/headers|next-intl\/server)["']/.test(content)) {
        violations.push(`${rel}: server-only import breaks static export`);
      }
      if (/^\s*["']use server["']/.test(content)) {
        violations.push(`${rel}: server action breaks static export`);
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps Three.js and table3d scene lazily loaded outside src/lib/table3d/", () => {
    const violations: string[] = [];
    for (const file of webSourceFiles) {
      const rel = relative(SRC_ROOT, file).replace(/\\/g, "/");
      if (rel.startsWith("lib/table3d/")) continue;
      const content = readFileSync(file, "utf8");
      for (const line of content.split(/\r?\n/)) {
        if (/^\s*import\s+(?!type\b)/.test(line) && /from\s+["'](?:three(?:\/[^"']*)?|@\/lib\/table3d\/scene|\.\/.*table3d\/scene)["']/.test(line)) {
          violations.push(`${rel}: static 3D import "${line.trim()}"`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps scripts/serve.ts free of node_modules imports (production image has none)", () => {
    const serve = readFileSync(join(WEB_ROOT, "scripts", "serve.ts"), "utf8");
    const imports = [...serve.matchAll(/^\s*import\s+[\s\S]*?from\s+["']([^"']+)["']/gm)].map((m) => m[1]!);
    const bad = imports.filter((spec) => !spec.startsWith("node:") && spec !== "bun" && !spec.startsWith("./"));
    expect(bad).toEqual([]);
  });

  it("forbids Framer Motion layout prop on motion elements and guards client process.env keys", () => {
    const layoutViolations: string[] = [];
    const envViolations: string[] = [];
    for (const file of webSourceFiles) {
      const rel = relative(WEB_ROOT, file);
      const content = readFileSync(file, "utf8");
      if (/<motion\.[a-zA-Z]+\b[^>]*\blayout(?:=|\s|>)/.test(content)) {
        layoutViolations.push(`${rel}: uses Framer Motion layout prop`);
      }
      for (const match of content.matchAll(/\bprocess\.env\.([A-Z0-9_]+)/g)) {
        const key = match[1]!;
        if (key !== "NODE_ENV" && key !== "ASSET_VERSION" && !key.startsWith("NEXT_PUBLIC_")) {
          envViolations.push(`${rel}: exposes process.env.${key}`);
        }
      }
    }
    expect(layoutViolations).toEqual([]);
    expect(envViolations).toEqual([]);
  });

  it("routes public/ asset URLs in components through asset() and restricts NewReleaseNotice to landing + lobby", () => {
    const rawAssets: string[] = [];
    const noticeUsers: string[] = [];
    for (const file of webSourceFiles) {
      const rel = relative(SRC_ROOT, file).replace(/\\/g, "/");
      const content = readFileSync(file, "utf8");
      if (/\bsrc=["']\/(?:table|avatars|audio|icon\.svg)/.test(content)) {
        rawAssets.push(`${rel}: raw public/ asset URL (wrap in asset())`);
      }
      if (/<NewReleaseNotice\b/.test(content)) {
        noticeUsers.push(rel);
      }
    }
    expect(rawAssets).toEqual([]);
    expect(noticeUsers.sort()).toEqual(["app/page.tsx", "components/RoomClient.tsx"]);

    // Verify RoomClient only renders NewReleaseNotice in the lobby phase branch.
    const roomClient = readFileSync(join(SRC_ROOT, "components", "RoomClient.tsx"), "utf8");
    expect(roomClient).toMatch(/snapshot\.phase === "lobby"\s*\?\s*\(\s*<>\s*<NewReleaseNotice \/>/);
  });

  it("keeps Rust server protocol enums and client action names in exact sync with @congcard/shared", () => {
    const typesRs = readFileSync(join(SERVER_SRC, "types.rs"), "utf8");
    expect(extractRustNamesMacro(typesRs, "Color")).toEqual([...COLORS]);
    expect(extractRustNamesMacro(typesRs, "Color").slice(0, 4)).toEqual([...LIGHT_COLORS]);
    expect(extractRustNamesMacro(typesRs, "Color").slice(4)).toEqual([...DARK_COLORS]);
    expect(extractRustNamesMacro(typesRs, "Mode")).toEqual([...MODE_IDS]);
    expect(extractRustNamesMacro(typesRs, "Avatar")).toEqual([...AVATARS]);
    expect(extractRustNamesMacro(typesRs, "Emote")).toEqual([...EMOTE_IDS]);

    // Every fail("code", ...) in Rust server must be mapped in RoomClient ERROR_MESSAGE_KEYS + en/id locales.
    const serverFiles = walkFiles(SERVER_SRC, [".rs"]);
    const serverErrorCodes = new Set<string>();
    for (const file of serverFiles) {
      if (file.includes(`${join("engine", "tests")}`)) continue;
      const content = readFileSync(file, "utf8");
      for (const m of content.matchAll(/\bfail\(\s*"([a-z0-9_]+)"/g)) {
        serverErrorCodes.add(m[1]!);
      }
    }
    const roomClient = readFileSync(join(SRC_ROOT, "components", "RoomClient.tsx"), "utf8");
    const errBlock = /const ERROR_MESSAGE_KEYS:[\s\S]*?\{([\s\S]*?)\};/.exec(roomClient)?.[1] ?? "";
    const mappedCodes = new Map<string, string>();
    for (const m of errBlock.matchAll(/([a-z0-9_]+)\s*:\s*"errors\.([^"]+)"/g)) {
      mappedCodes.set(m[1]!, m[2]!);
    }

    const missingMappings: string[] = [];
    const missingLocales: string[] = [];
    for (const code of serverErrorCodes) {
      const i18nKey = mappedCodes.get(code);
      if (!i18nKey) {
        missingMappings.push(code);
      } else {
        if (!(i18nKey in en.errors)) missingLocales.push(`en.errors.${i18nKey}`);
        if (!(i18nKey in id.errors)) missingLocales.push(`id.errors.${i18nKey}`);
      }
    }
    expect(missingMappings).toEqual([]);
    expect(missingLocales).toEqual([]);
  });

  it("enforces custom themed scrollbars globally and on CardsModal", () => {
    const foundation = readFileSync(join(SRC_ROOT, "styles", "foundation.css"), "utf8");
    const cardsModal = readFileSync(join(SRC_ROOT, "components", "CardsModal.tsx"), "utf8");
    expect(foundation).toContain("*::-webkit-scrollbar-button");
    expect(foundation).toContain("scrollbar-width: thin;");
    expect(cardsModal).toContain("premium-scroll");
  });

  it("keeps Rust engine clock-free, WebKit 3D flips visibility-guarded, and component deadlines server-synced", () => {
    // 1. Rust src/engine/ must never call wall/monotonic system clocks directly (caller sets Game::now).
    const engineFiles = walkFiles(join(SERVER_SRC, "engine"), [".rs"]).filter(
      (file) => !file.includes(`${join("engine", "tests")}`)
    );
    const clockCalls: string[] = [];
    for (const file of engineFiles) {
      const content = readFileSync(file, "utf8");
      if (/\b(?:SystemTime|Instant)::now\s*\(/.test(content)) {
        clockCalls.push(relative(REPO_ROOT, file));
      }
    }
    expect(clockCalls).toEqual([]);

    // 2. Any CSS file using backface-visibility: hidden must also hide the inactive face with visibility: hidden (WebKit).
    const cssFiles = walkFiles(join(SRC_ROOT, "styles"), [".css"]);
    const missingVisibility: string[] = [];
    for (const file of cssFiles) {
      const content = readFileSync(file, "utf8");
      if (/backface-visibility:\s*hidden/.test(content) && !/visibility:\s*hidden/.test(content)) {
        missingVisibility.push(relative(WEB_ROOT, file));
      }
    }
    expect(missingVisibility).toEqual([]);

    // 3. Components must never compare raw local Date.now() without server clockOffset / serverNow (prefer useNowAt/useSecondsLeft).
    const rawClocks: string[] = [];
    for (const file of walkFiles(join(SRC_ROOT, "components"), [".ts", ".tsx"])) {
      const content = readFileSync(file, "utf8");
      for (const line of content.split(/\r?\n/)) {
        if (/\bDate\.now\(\)/.test(line) && !/(?:clockOffset|serverNow)/.test(line)) {
          rawClocks.push(`${relative(WEB_ROOT, file)}: ${line.trim()}`);
        }
      }
    }
    expect(rawClocks).toEqual([]);
  });

  it("mounts a room once per code and loads the parts of a running game with gamePart()", () => {
    // Another key, or a second place that mounts it, would leave the room in the middle of a game.
    const mounts = webSourceFiles.flatMap((file) => [...readFileSync(file, "utf8").matchAll(/<RoomClient\b[^>]*>/g)].map((match) => match[0]));
    expect(mounts).toEqual(["<RoomClient key={code} code={code} />"]);

    // A bare dynamic() is neither preloaded in the lobby nor reloaded after a release has removed its file.
    const roomClient = readFileSync(join(SRC_ROOT, "components", "RoomClient.tsx"), "utf8");
    expect(roomClient.match(/\bdynamic\(/g)).toHaveLength(1);
    const parts = [...roomClient.matchAll(/= gamePart\(\(\) => import\("\.\/(\w+)"\)/g)].map((match) => match[1]!);
    expect(parts.length).toBeGreaterThan(5);
    // Everything else loads with the lobby. Add a component here only if the lobby or the bare board shows it.
    const withTheLobby = [
      "AnimationProvider",
      "AudioControls",
      "Avatar",
      "AvatarGrid",
      "CardView",
      "ChallengeModal",
      "ColorPicker",
      "GraphicsToggle",
      "HandSwapPanel",
      "LagMonitor",
      "LanguageToggle",
      "ModeDeck",
      "MusicLayer",
      "NewReleaseNotice",
      "NotifyToggle",
      "PingBadge",
      "ProfileDialog",
      "ReactionMenu",
      "RoundChat",
      "TableScene",
      "TeamBadge",
      "ToolsMenu",
      "TurnAlertLayer",
      "TurnBanner",
      "UnoButton"
    ];
    const imported = [...roomClient.matchAll(/^import (?!type\b)[^;]*? from "\.\/(\w+)";/gm)].map((match) => match[1]!);
    expect(
      imported.filter((name) => !withTheLobby.includes(name)),
      "a part that only a running game shows must be loaded with gamePart(() => import(...)) in RoomClient.tsx"
    ).toEqual([]);
  });

  it("lets endless animations change only opacity and transform", () => {
    const css = walkFiles(join(SRC_ROOT, "styles"), [".css"]).map((file) => readFileSync(file, "utf8")).join("\n");
    const frames = new Map(
      [...css.matchAll(/@keyframes\s+([\w-]+)\s*\{((?:[^{}]*\{[^{}]*\})*)\s*\}/g)].map((match) => [
        match[1]!,
        [...match[2]!.matchAll(/([\w-]+)\s*:/g)].map((property) => property[1]!)
      ])
    );
    const endless = [...css.matchAll(/animation(?:-name)?:([^;]*\binfinite\b[^;]*);/g)].flatMap((match) => match[1]!.split(/[\s,]+/).filter((word) => frames.has(word)));
    expect(endless.length).toBeGreaterThan(5);
    const repainting = endless.flatMap((name) => frames.get(name)!.filter((property) => !["opacity", "transform"].includes(property)).map((property) => `${name}: ${property}`));
    expect(repainting).toEqual([]);
  });

  it("creates audio contexts only in lib/audio.ts, which waits for a gesture", () => {
    const users = webSourceFiles.filter((file) => /new (?:window\.)?(?:webkit)?AudioContext\b|new AudioContextClass/i.test(readFileSync(file, "utf8")));
    expect(users.map((file) => relative(SRC_ROOT, file).replace(/\\/g, "/")).filter((file) => file !== "lib/audio.ts")).toEqual([]);
  });
});
