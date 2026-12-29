import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = resolve(process.cwd(), "..", "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replace(/\r/g, "");
const inFolder = (folder: string) => readdirSync(join(ROOT, folder)).filter((name) => name.endsWith(".md")).map((name) => join(folder, name));
const DOCS = [".", "apps/web", "apps/server-rs", "apps/web/bench", "apps/server-rs/bench"].flatMap(inFolder);

describe("the documentation", () => {
  it("links to files that exist", () => {
    const broken = DOCS.flatMap((doc) =>
      [...read(doc).matchAll(/\]\((?!https?:|#|mailto:)([^)#\s]+)[^)]*\)/g)]
        .map((match) => match[1]!)
        .filter((link) => !existsSync(join(ROOT, dirname(doc), link)))
        .map((link) => `${doc}: ${link}`)
    );
    expect(broken).toEqual([]);
  });

  it("names scripts that exist", () => {
    const scripts = ["package.json", "apps/web/package.json", "apps/server-rs/package.json"].flatMap((file) => Object.keys(JSON.parse(read(file)).scripts));
    const unknown = DOCS.flatMap((doc) =>
      [...read(doc).matchAll(/\bbun run ([\w:-]+)/g)].filter((match) => !scripts.includes(match[1]!)).map((match) => `${doc}: ${match[0]}`)
    );
    expect(unknown).toEqual([]);
  });

  it("lists every variable of the server", () => {
    const config = read("apps/server-rs/src/config.rs").split("#[cfg(test)]")[0]!;
    const variables = [...new Set([...config.matchAll(/(?:number|choice|opt_text|get|text)\(\s*"([A-Z][A-Z_]+)"/g)].map((match) => match[1]!))].sort();
    expect(variables).toContain("REDIS_URL");
    const example = [...read("apps/server-rs/.env.example").matchAll(/^(?:# )?([A-Z][A-Z_]+)=/gm)].map((match) => match[1]!).sort();
    const table = [...read("apps/server-rs/README.md").matchAll(/^\| `([A-Z][A-Z_]+)` \|/gm)].map((match) => match[1]!).sort();
    expect(example).toEqual(variables);
    expect(table).toEqual(variables);
  });
});
