import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import id from "../messages/id.json";

function flatten(node: object, prefix = ""): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === "string") {
      out.set(prefix + key, value);
    } else {
      for (const [childKey, childValue] of flatten(value, `${prefix}${key}.`)) out.set(childKey, childValue);
    }
  }
  return out;
}

function placeholders(message: string): string[] {
  return [...message.matchAll(/\{(\w+)/g)].map((match) => match[1]!).sort();
}

describe("message files", () => {
  const english = flatten(en);
  const indonesian = flatten(id);

  it("have identical key sets", () => {
    expect([...indonesian.keys()].sort()).toEqual([...english.keys()].sort());
  });

  it("use the same placeholders for every key", () => {
    for (const [key, message] of english) {
      expect(placeholders(indonesian.get(key) ?? ""), key).toEqual(placeholders(message));
    }
  });

  it("have no English words that Indonesian texts translate elsewhere", () => {
    const english = /\b(?:room|lobby|paused|resumed|away|offline|shortcut|drawn|value|special|the|is|was|until|players?|cards?(?! ?s\b))\b/i;
    const names = /Batch Cards/g;
    const left = [...indonesian].filter(([, message]) => english.test(message.replace(/\{\w+/g, "").replace(names, "")));
    expect(left).toEqual([]);
  });
});
