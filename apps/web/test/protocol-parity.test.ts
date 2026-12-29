import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_COOLDOWN_MS, CHAT_MAX_LENGTH, DEFAULT_ROOM_SETTINGS, EMOTE_COOLDOWN_MS, ROOM_CODE_ALPHABET, TEAM_PLAYER_COUNT } from "@congcard/shared/protocol";
import en from "../messages/en.json";
import id from "../messages/id.json";
import { translateLog, type Translate } from "../src/lib/log";

/** The server is written in Rust and shares no code with the client, so these tests compare the sources. */
const ROOT = resolve(process.cwd(), "..", "..");
const SERVER = join(ROOT, "apps", "server-rs", "src");
const read = (...path: string[]) => readFileSync(join(...path), "utf8");
const rust = (name: string) => read(SERVER, name);
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? sources(join(dir, entry.name)) : /\.tsx?$/.test(entry.name) ? [read(dir, entry.name)] : []
  );
const web = sources(join(process.cwd(), "src")).join("\n");
const protocol = read(ROOT, "packages", "shared", "src", "protocol.ts");
const all = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map((match) => match[1]!))].sort();
const withoutTests = (text: string) => text.split("#[cfg(test)]")[0]!;

/** The names of the members of an interface, without those of nested objects. */
function members(name: string): string[] {
  const body = new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`).exec(protocol.replace(/\r/g, ""))?.[1];
  if (!body) throw new Error(`No interface ${name}`);
  return all(body, /^ {2}(\w+)\??:/gm);
}

describe("the Rust server and the client speak the same protocol", () => {
  it("in the messages of the client", () => {
    const handled = all(rust("actions.rs") + rust("room.rs"), /"((?:room|game|chat)\.\w+)"(?= (?:=>|\|))/g);
    handled.push(...all(rust("room.rs"), /\| "((?:room|game|chat)\.\w+)"/g));
    const sent = all(web, /\bsend\(\s*"([a-z]+\.\w+)"/g);
    expect(sent.length).toBeGreaterThan(20);
    expect(sent.filter((name) => !handled.includes(name))).toEqual([]);
  });

  it("in the messages of the server", () => {
    const sent = all(withoutTests(rust("room.rs")), /\.data\("([\w.]+)"/g);
    const received = all(web, /onMessage(?:<[^>]*>)?\(\s*"([\w.]+)"/g);
    expect(sent).toContain("state.delta");
    expect(sent.filter((name) => !received.includes(name))).toEqual([]);
  });

  it("in the fields of a snapshot, a delta, and the settings", () => {
    const frame = withoutTests(rust("frame.rs"));
    const written = new Set(all(frame, /"([a-z]\w*)"/gi));
    const missing = (name: string) => members(name).filter((field) => !written.has(field)).map((field) => `${name}.${field}`);
    // The delta writes "actionLog" and "presentationEvents" with an ending.
    const endings = /^(actionLog|presentationEvents)(Append|Replace)$/;
    expect([...missing("GameSnapshot"), ...missing("GameSnapshotDelta"), ...missing("PublicPlayer")].filter((field) => !endings.test(field.split(".")[1]!))).toEqual([]);
    const settings = rust("settings.rs");
    expect(Object.keys(DEFAULT_ROOM_SETTINGS).filter((key) => !settings.includes(`"${key}"`))).toEqual([]);
  });

  it("in the limits", () => {
    const constant = (file: string, name: string) => {
      const value = new RegExp(`const ${name}: [^=]+= (?:b?"([^"]+)"|([\\d_]+));`).exec(rust(file));
      return value?.[1] ?? Number(value?.[2]?.replaceAll("_", ""));
    };
    expect(constant("chat.rs", "CHAT_MAX_LENGTH")).toBe(CHAT_MAX_LENGTH);
    expect(constant("room.rs", "CHAT_COOLDOWN_MS")).toBe(CHAT_COOLDOWN_MS);
    expect(constant("room.rs", "EMOTE_COOLDOWN_MS")).toBe(EMOTE_COOLDOWN_MS);
    expect(constant("settings.rs", "TEAM_PLAYERS")).toBe(TEAM_PLAYER_COUNT);
    expect(constant("server.rs", "ROOM_CODE_LETTERS")).toBe(ROOM_CODE_ALPHABET);
    const kept = (name: string) => Number(new RegExp(`const ${name} = (\\d+);`).exec(protocol)?.[1]);
    expect(constant("engine/mod.rs", "LOG_LIMIT")).toBe(kept("SNAPSHOT_ACTION_LOG_LIMIT"));
    expect(constant("engine/mod.rs", "EVENT_LIMIT")).toBe(kept("SNAPSHOT_PRESENTATION_EVENT_LIMIT"));
  });
});

describe("the action log", () => {
  const engine = readdirSync(join(SERVER, "engine")).filter((name) => name.endsWith(".rs")).map((name) => withoutTests(rust(`engine/${name}`))).join("\n");
  // Every sentence in the engine, except those of a refusal.
  const templates = all(engine.replace(/\b(?:fail|ensure_host)\([^;{}]*?"[^"]*\."\s*\)/g, ""), /(?<!\/\/[^\n]*)"([^"\n]*\w[^"\n]*\.)"/g);

  /** Something each placeholder of the server can stand for. */
  const VALUES = ["Ana", "3", "red 5", "skip", "steal", "blue", "a spectator", "reconnected", "is away", "stack or draw", "s", "", "drew one card"];
  function* fill(template: string): Generator<string> {
    const at = /\{[^}]*\}/.exec(template);
    if (!at) return yield template;
    for (const value of VALUES) yield* fill(template.slice(0, at.index) + value + template.slice(at.index + at[0].length));
  }
  const lookup = (messages: object): Translate => (key) => {
    const text = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], messages);
    if (typeof text !== "string") throw new Error(`Missing message ${key}`);
    return `<${key}>`;
  };

  it("has a translation for every sentence of the server", () => {
    expect(templates.length).toBeGreaterThan(50);
    for (const t of [lookup(en), lookup(id)]) {
      const unknown = templates.filter((template) => {
        for (const line of fill(template)) if (/^<log\./.test(translateLog(line, t))) return false;
        return true;
      });
      expect(unknown).toEqual([]);
    }
  });
});
