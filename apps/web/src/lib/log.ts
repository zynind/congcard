// The server writes actionLog messages in English from a small, known set of
// templates (apps/server/src/engine/game.ts). We translate them client-side by
// O(1) exact/last-char dispatch so the log follows the UI locale without protocol changes.

export type Translate = (key: string, values?: Record<string, string | number>) => string;

interface Pattern {
  hint?: string;
  re: RegExp;
  key: string;
  values?: (match: RegExpMatchArray, t: Translate) => Record<string, string | number>;
}

const CARD_VALUE_KEYS: Record<string, string> = {
  skip: "log.valSkip",
  reverse: "log.valReverse",
  draw1: "log.valDraw1",
  draw2: "log.valDraw2",
  draw5: "log.valDraw5",
  flip: "log.valFlip",
  wild: "log.valWild",
  wild2: "log.valWild2",
  wild3: "log.valWild3",
  wild4: "log.valWild4",
  wildColor: "log.valWildColor",
  flashbang: "log.valFlashbang",
  throwup: "log.valThrowup",
  steal: "log.valSteal",
  favor: "log.valFavor",
  peek: "log.valPeek",
  vote: "log.valVote",
  chaosCard: "log.valChaosCard",
  timeskip: "log.valTimeskip",
  mirror: "log.valMirror",
  pandemic: "log.valPandemic",
  magnet: "log.valMagnet",
  jackpot: "log.valJackpot",
  roulette: "log.valRoulette",
  nuke: "log.valNuke",
  mime: "log.valMime"
};

const VALID_COLORS = new Set(["red", "yellow", "green", "blue", "orange", "cyan", "purple", "pink"]);

function isValidCardValue(raw: string): boolean {
  if (raw.length === 1) {
    const c = raw.charCodeAt(0);
    return c >= 48 && c <= 57;
  }
  return raw in CARD_VALUE_KEYS;
}

function parseNonNegInt(raw: string): number {
  if (raw.length === 0) return -1;
  let n = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const d = raw.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return -1;
    n = n * 10 + d;
  }
  return n;
}

function cardName(color: string | undefined, value: string, t: Translate): string {
  const valueLabel = CARD_VALUE_KEYS[value] ? t(CARD_VALUE_KEYS[value]) : value;
  return color ? t("log.cardWithColor", { value: valueLabel, color: t(`colors.${color}`) }) : valueLabel;
}

function parseColorAndValue(cardStr: string): { color?: string; value: string } | null {
  const sp = cardStr.indexOf(" ");
  if (sp < 0) return isValidCardValue(cardStr) ? { value: cardStr } : null;
  const color = cardStr.slice(0, sp);
  const value = cardStr.slice(sp + 1);
  return VALID_COLORS.has(color) && isValidCardValue(value) ? { color, value } : null;
}

const EXACT_LOG_KEYS = new Map<string, string>([
  ["Room settings were updated.", "settingsUpdated"],
  ["Turn direction changed.", "reversed"],
  ["Every hand moved one seat.", "handsRotated"],
  ["Discard pile was shuffled into the draw pile.", "reshuffled"],
  ["The draw pile ran out of cards.", "deckExhausted"],
  ["Game paused until at least two active players return.", "gamePaused"],
  ["Game resumed.", "gameResumed"],
  ["Flashbang shuffled every active hand.", "chaosFlashbang"],
  ["Disconnected lobby players were removed before the round started.", "removedDisconnectedLobby"],
  ["Disconnected participants were removed from the room.", "removedDisconnected"]
]);

// Suffix-only single-name templates grouped by the char immediately preceding the trailing '.'.
const SUFFIX_BY_LAST_CHAR: Record<number, ReadonlyArray<readonly [string, string]>> = {
  100: [ // 'd'
    [" timed out and drew one card.", "timedOut"],
    [" drew one card.", "drewOne"],
    [" was skipped.", "skipped"],
    [" reconnected.", "reconnected"],
    [" disconnected.", "disconnected"],
    [" returned to the table.", "returned"],
    [" auto-drew one card while disconnected.", "autoDrewOne"],
    [" auto-passed while disconnected.", "autoPassed"],
    [" finished last in Last Stand.", "lastStandLoser"],
    [" joined the next round.", "joinedNextRound"]
  ],
  101: [ // 'e'
    [" called One.", "calledOne"],
    [" won the challenge.", "wonChallenge"],
    [" must choose whether to challenge.", "mustChallenge"],
    [" returned to the table.", "returned"]
  ],
  103: [ // 'g'
    [" passed after drawing.", "passed"],
    [" began dealing.", "beganDealing"]
  ],
  107: [ // 'k'
    [" reshuffled the deck.", "reshuffledRoundDeck"]
  ],
  109: [ // 'm'
    [" joined the room.", "joined"],
    [" left the room.", "left"],
    [" was kicked from the room.", "kicked"]
  ],
  112: [ // 'p'
    [" auto-drew during Time Skip.", "chaosTimeskipDrew"]
  ],
  110: [ // 'n'
    ["'s Time Skip returned the turn.", "chaosTimeskipReturned"]
  ],
  114: [ // 'r'
    [" joined as a waiting player.", "joinedWaiting"],
    [" joined as a spectator.", "joinedSpectator"],
    [" reconnected as a waiting player.", "reconnectedWaiting"],
    [" reconnected as a spectator.", "reconnectedSpectator"],
    [" is now the dealer.", "newDealer"]
  ],
  115: [ // 's'
    [" drew two cards.", "drewTwo"],
    [" took four cards.", "tookFour"]
  ],
  116: [ // 't'
    [" is now the host.", "newHost"],
    [" passed because no cards were left.", "passedEmpty"],
    [" is on auto play until they reconnect.", "autoPlay"]
  ],
  121: [ // 'y'
    [" is not ready.", "notReady"],
    [" is ready.", "ready"],
    [" is away.", "away"],
    [" auto-drew one card while away.", "autoDrewOneAway"],
    [" auto-passed while away.", "autoPassedAway"]
  ]
};

const FALLBACK_PATTERNS: Pattern[] = [
  { hint: " caught ", re: /^(.+) caught (.+)\.$/, key: "caught", values: (m) => ({ name: m[1]!, target: m[2]! }) },
  { hint: " swapped hands with ", re: /^(.+) swapped hands with (.+)\.$/, key: "handsSwapped", values: (m) => ({ name: m[1]!, target: m[2]! }) },
  { hint: " deflected ", re: /^(.+) deflected (\d+) cards? to (.+)\.$/, key: "deflected", values: (m) => ({ name: m[1]!, count: Number(m[2]), target: m[3]! }) },
  { hint: " stacked cards.", re: /^(.+) drew (\d+) stacked cards\.$/, key: "drewStacked", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " after Steal.", re: /^(.+) drew (\d+) cards after Steal\.$/, key: "drewAfterSteal", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " to find ", re: /^(.+) drew (\d+) cards to find (?:\d+ )?(red|yellow|green|blue|orange|cyan|purple|pink)(?: cards?)?\.$/, key: "drewForColor", values: (m, t) => ({ name: m[1]!, count: Number(m[2]), color: t(`colors.${m[3]}`) }) },
  { hint: " drew ", re: /^(.+) drew (\d+) cards\.$/, key: "drewCards", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " threw up ", re: /^(.+) threw up (\d+) cards?\.$/, key: "chaosThrowup", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " Nuke countdown ", re: /^(.+) took (\d+) Nuke countdown cards?\.$/, key: "chaosNukePenalty", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " busted out with ", re: /^(.+) busted out with (\d+) cards\.$/, key: "chaosBust", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " chose ", re: /^(.+) chose (.+) for (steal|favor)\.$/, key: "chaosChoseTarget", values: (m, t) => ({ name: m[1]!, target: m[2]!, value: cardName(undefined, m[3]!, t) }) },
  { hint: " received a card from ", re: /^(.+) received a card from (.+)\.$/, key: "chaosReceivedCard", values: (m) => ({ name: m[1]!, target: m[2]! }) },
  { hint: " flipped the deck ", re: /^(.+) flipped the deck (\d+) times?\.$/, key: "flipped", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " won the round ", re: /^(.+) won the round with (\d+) points\.$/, key: "wonRound", values: (m) => ({ name: m[1]!, points: Number(m[2]) }) },
  { hint: " dealing started.", re: /^Round (\d+) dealing started\.$/, key: "dealingStarted", values: (m) => ({ number: Number(m[1]) }) },
  { hint: " started.", re: /^Round (\d+) started\.$/, key: "roundStarted", values: (m) => ({ number: Number(m[1]) }) },
  { hint: "fresh deck of ", re: /^A fresh deck of (\d+) cards was added to the draw pile\.$/, key: "freshDeckAdded", values: (m) => ({ count: Number(m[1]) }) },
  { hint: " players were skipped", re: /^(\d+) players were skipped by the batch\.$/, key: "batchSkipped", values: (m) => ({ count: Number(m[1]) }) },
  { hint: "Turn direction changed ", re: /^Turn direction changed (\d+) times\.$/, key: "batchReversed", values: (m) => ({ count: Number(m[1]) }) },
  { hint: " lost the challenge ", re: /^(.+) lost the challenge and drew (\d+) cards\.$/, key: "lostChallenge", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " took ", re: /^(.+) took (\d+) cards\.$/, key: "tookCards", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " must choose: challenge", re: /^(.+) must choose: challenge, stack, or accept (\d+) cards\.$/, key: "mustChallengeStack", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " must stack or draw ", re: /^(.+) must stack or draw (\d+) cards\.$/, key: "mustStackOrDraw", values: (m) => ({ name: m[1]!, count: Number(m[2]) }) },
  { hint: " finished in place ", re: /^(.+) finished in place (\d+)\.$/, key: "lastStandFinished", values: (m) => ({ name: m[1]!, rank: Number(m[2]) }) }
];

export function translateLog(message: string, t: Translate): string {
  const exactKey = EXACT_LOG_KEYS.get(message);
  if (exactKey !== undefined) {
    return t(`log.${exactKey}`, {});
  }

  const len = message.length;
  if (len < 3 || message.charCodeAt(len - 1) !== 46 /* '.' */) {
    return message;
  }

  // Hot path 1: "<name> played a batch of <n> <val> cards." / "<name> played <card>."
  const playedIdx = message.indexOf(" played ");
  if (playedIdx > 0) {
    const rest = message.slice(playedIdx + 8, len - 1);
    if (rest.startsWith("a batch of ") && rest.endsWith(" cards")) {
      const inner = rest.slice(11, rest.length - 6);
      const sp = inner.indexOf(" ");
      if (sp > 0) {
        const count = parseNonNegInt(inner.slice(0, sp));
        const val = inner.slice(sp + 1);
        if (count >= 0 && isValidCardValue(val)) {
          return t("log.playedBatch", { name: message.slice(0, playedIdx), count, value: cardName(undefined, val, t) });
        }
      }
    } else {
      const parsed = parseColorAndValue(rest);
      if (parsed) {
        return t("log.played", { name: message.slice(0, playedIdx), card: cardName(parsed.color, parsed.value, t) });
      }
    }
  }

  // Hot path 2: O(1) last-char suffix table ("<name><suffix>")
  const lastChar = message.charCodeAt(len - 2);
  const suffixGroup = SUFFIX_BY_LAST_CHAR[lastChar];
  if (suffixGroup !== undefined) {
    for (let i = 0; i < suffixGroup.length; i += 1) {
      const [suffix, key] = suffixGroup[i]!;
      if (len > suffix.length && message.endsWith(suffix)) {
        return t(`log.${key}`, { name: message.slice(0, len - suffix.length) });
      }
    }
  }

  // Hot path 3: high-frequency parametric templates without RegExp
  if (lastChar === 100 /* 'd' */ && message.endsWith(" card.")) {
    const findIdx = message.indexOf(" cards to find ");
    if (findIdx > 0) {
      const drewIdx = message.indexOf(" drew ");
      if (drewIdx > 0 && drewIdx < findIdx) {
        const count = parseNonNegInt(message.slice(drewIdx + 6, findIdx));
        const tail = message.slice(findIdx + 15, len - 6);
        const sp = tail.indexOf(" ");
        const color = sp > 0 ? tail.slice(sp + 1) : tail;
        if (count >= 0 && VALID_COLORS.has(color) && (sp < 0 || parseNonNegInt(tail.slice(0, sp)) >= 0)) {
          return t("log.drewForColor", { name: message.slice(0, drewIdx), count, color: t(`colors.${color}`) });
        }
      }
    }
  } else if (lastChar === 115 /* 's' */) {
    if (message.endsWith(" cards.")) {
      const stackIdx = message.indexOf(" must stack or draw ");
      if (stackIdx > 0) {
        const count = parseNonNegInt(message.slice(stackIdx + 20, len - 7));
        if (count >= 0) return t("log.mustStackOrDraw", { name: message.slice(0, stackIdx), count });
      }
      const drewIdx = message.indexOf(" drew ");
      if (drewIdx > 0 && !message.includes(" lost the challenge ")) {
        if (message.endsWith(" stacked cards.")) {
          const count = parseNonNegInt(message.slice(drewIdx + 6, len - 15));
          if (count >= 0) return t("log.drewStacked", { name: message.slice(0, drewIdx), count });
        } else {
          const count = parseNonNegInt(message.slice(drewIdx + 6, len - 7));
          if (count >= 0) return t("log.drewCards", { name: message.slice(0, drewIdx), count });
        }
      }
    } else if (message.endsWith(" points.")) {
      const wonIdx = message.indexOf(" won the round with ");
      if (wonIdx > 0) {
        const points = parseNonNegInt(message.slice(wonIdx + 20, len - 8));
        if (points >= 0) return t("log.wonRound", { name: message.slice(0, wonIdx), points });
      }
    }
  } else if (lastChar === 112 /* 'p' */ && message.endsWith(" during Time Skip.")) {
    const apIdx = message.indexOf(" auto-played ");
    if (apIdx > 0) {
      const parsed = parseColorAndValue(message.slice(apIdx + 13, len - 18));
      if (parsed) {
        return t("log.chaosTimeskipPlayed", { name: message.slice(0, apIdx), card: cardName(parsed.color, parsed.value, t) });
      }
    }
  } else if (message.startsWith("Active color is ")) {
    const color = message.slice(16, len - 1);
    if (VALID_COLORS.has(color)) {
      return t("log.activeColor", { color: t(`colors.${color}`) });
    }
  }

  // Hot path 4: "<name> caught <target>." / "<name> swapped hands with <target>." / "<name> deflected <n> cards to <target>."
  const caughtIdx = message.indexOf(" caught ");
  if (caughtIdx > 0) {
    return t("log.caught", { name: message.slice(0, caughtIdx), target: message.slice(caughtIdx + 8, len - 1) });
  }
  const swapIdx = message.indexOf(" swapped hands with ");
  if (swapIdx > 0) {
    return t("log.handsSwapped", { name: message.slice(0, swapIdx), target: message.slice(swapIdx + 20, len - 1) });
  }
  const deflIdx = message.indexOf(" deflected ");
  if (deflIdx > 0) {
    const toIdx = message.indexOf(" to ", deflIdx + 11);
    if (toIdx > 0) {
      const mid = message.slice(deflIdx + 11, toIdx);
      const sp = mid.indexOf(" ");
      const count = sp > 0 ? parseNonNegInt(mid.slice(0, sp)) : -1;
      const unit = sp > 0 ? mid.slice(sp + 1) : "";
      if (count >= 0 && (unit === "card" || unit === "cards")) {
        return t("log.deflected", { name: message.slice(0, deflIdx), count, target: message.slice(toIdx + 4, len - 1) });
      }
    }
  }

  for (let i = 0; i < FALLBACK_PATTERNS.length; i += 1) {
    const pattern = FALLBACK_PATTERNS[i]!;
    if (pattern.hint && !message.includes(pattern.hint)) {
      continue;
    }
    const match = message.match(pattern.re);
    if (match) {
      return t(`log.${pattern.key}`, pattern.values ? pattern.values(match, t) : { name: match[1]! });
    }
  }

  return message;
}

export const LOG_ICON: Record<string, string> = {
  batch: "*",
  deal: "#",
  room: "👥",
  play: "🎴",
  draw: "🃏",
  skip: "⛔",
  reverse: "🔄",
  wild: "🌈",
  challenge: "⚔️",
  one: "☝️",
  round: "🏁",
  error: "⚠️"
};
