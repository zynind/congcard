import { describe, expect, it } from "vitest";
import { translateLog, type Translate } from "../src/lib/log";
import idMessages from "../messages/id.json";
import enMessages from "../messages/en.json";

const t: Translate = (key, values) => `${key}|${JSON.stringify(values ?? {})}`;

// One sample per server log template (BE/src/engine/game.ts pushLog calls).
const ALL_TEMPLATES = [
  "A timed out and drew one card.",
  "A lost the challenge and drew 6 cards.",
  "A won the challenge.",
  "A took four cards.",
  "A took 6 cards.",
  "A must choose whether to challenge.",
  "A must choose: challenge, stack, or accept 4 cards.",
  "A must stack or draw 4 cards.",
  "A played red 7.",
  "A played blue skip.",
  "A played green reverse.",
  "A played yellow draw2.",
  "A played wild.",
  "A played wild4.",
  "A played a batch of 3 skip cards.",
  "A drew one card.",
  "A drew two cards.",
  "A drew 4 cards.",
  "A drew 6 stacked cards.",
  "A drew 2 cards after Steal.",
  "A drew 4 cards to find 1 blue card.",
  "A passed after drawing.",
  "A called One.",
  "A was skipped.",
  "Turn direction changed.",
  "Active color is blue.",
  "A won the round with 42 points.",
  "A finished in place 1.",
  "A finished last in Last Stand.",
  "Round 2 started.",
  "Round 2 dealing started.",
  "Discard pile was shuffled into the draw pile.",
  "A fresh deck of 108 cards was added to the draw pile.",
  "A caught B.",
  "A joined the room.",
  "A left the room.",
  "A reconnected.",
  "A reconnected as a waiting player.",
  "A reconnected as a spectator.",
  "A disconnected.",
  "Disconnected lobby players were removed before the round started.",
  "Disconnected participants were removed from the room.",
  "A is not ready.",
  "A is ready.",
  "A was kicked from the room.",
  "A is now the host.",
  "Room settings were updated.",
  "A flipped the deck 2 times.",
  "A swapped hands with B.",
  "Every hand moved one seat.",
  "A deflected 4 cards to B."
];

function strictT(messages: unknown, locale: string): Translate {
  return (key) => {
    const value = key.split(".").reduce<unknown>((node, part) => {
      if (node && typeof node === "object" && part in node) {
        return (node as Record<string, unknown>)[part];
      }
      return undefined;
    }, messages);

    if (typeof value !== "string") {
      throw new Error(`Missing message "${key}" in locale "${locale}"`);
    }
    return value;
  };
}

describe("translateLog", () => {
  it("translates a colored card play, composing the card name", () => {
    expect(translateLog("Zainal played red 7.", t)).toBe(
      'log.played|{"name":"Zainal","card":"log.cardWithColor|{\\"value\\":\\"7\\",\\"color\\":\\"colors.red|{}\\"}"}'
    );
  });

  it("translates a wild4 play without a color", () => {
    expect(translateLog("Zainal played wild4.", t)).toBe('log.played|{"name":"Zainal","card":"log.valWild4|{}"}');
  });

  it("does not swallow the timeout template with the generic draw one", () => {
    expect(translateLog("Player timed out and drew one card.", t)).toContain("log.timedOut");
    expect(translateLog("Player drew one card.", t)).toContain("log.drewOne");
  });

  it("distinguishes ready from not ready", () => {
    expect(translateLog("Player is ready.", t)).toContain("log.ready");
    expect(translateLog("Player is not ready.", t)).toContain("log.notReady");
  });

  it("translates hand exchanges and deflected penalties with both names", () => {
    expect(translateLog("Rani swapped hands with Budi.", t)).toBe('log.handsSwapped|{"name":"Rani","target":"Budi"}');
    expect(translateLog("Every hand moved one seat.", t)).toBe("log.handsRotated|{}");
    expect(translateLog("Rani deflected 6 cards to Budi.", t)).toBe('log.deflected|{"name":"Rani","count":6,"target":"Budi"}');
  });

  it("passes unknown messages (emotes) through untouched", () => {
    expect(translateLog("Zainal: Hello!", t)).toBe("Zainal: Hello!");
  });

  it("has a translation in every locale for every server log template without silent fallthrough", () => {
    for (const [messages, locale] of [
      [idMessages, "id"],
      [enMessages, "en"]
    ] as const) {
      const lookup = strictT(messages, locale);
      for (const template of ALL_TEMPLATES) {
        // Must match a pattern (never silently return the raw template) and resolve a valid key
        expect(translateLog(template, t), `${locale} matched: ${template}`).toMatch(/^log\./);
        expect(() => translateLog(template, lookup), `${locale}: ${template}`).not.toThrow();
      }
    }
  });
});
