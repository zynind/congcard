// The server writes actionLog messages in English from a small, known set of
// templates (apps/server/src/engine/game.ts). We translate them client-side by
// fast exact/keyword dispatch so the log follows the UI locale without protocol changes.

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

const CARD_VALUE_PATTERN = "\\d|skip|reverse|draw1|draw2|draw5|flip|wild2|wild3|wild4|wildColor|wild|flashbang|throwup|steal|favor|peek|vote|chaosCard|timeskip|mirror|pandemic|magnet|jackpot|roulette|nuke|mime";

function cardName(color: string | undefined, value: string, t: Translate): string {
  const valueLabel = CARD_VALUE_KEYS[value] ? t(CARD_VALUE_KEYS[value]) : value;
  if (!color) {
    return valueLabel;
  }

  return t("log.cardWithColor", { value: valueLabel, color: t(`colors.${color}`) });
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

const PLAYED_RE = new RegExp(`^(.+) played (?:(red|yellow|green|blue|orange|cyan|purple|pink) )?(${CARD_VALUE_PATTERN})\\.$`);
const PLAYED_BATCH_RE = new RegExp(`^(.+) played a batch of (\\d+) (${CARD_VALUE_PATTERN}) cards\\.$`);
const AUTO_PLAYED_RE = new RegExp(`^(.+) auto-played (?:(red|yellow|green|blue|orange|cyan|purple|pink) )?(${CARD_VALUE_PATTERN}) during Time Skip\\.$`);

// Order matters: more specific templates first ("timed out and drew one card"
// would otherwise be swallowed by "drew one card"). Hot gameplay patterns sit
// near the front so typical logs match in 1-2 checks.
const PATTERNS: Pattern[] = [
  {
    hint: " played a batch of ",
    re: PLAYED_BATCH_RE,
    key: "playedBatch",
    values: (match, t) => ({ name: match[1], count: Number(match[2]), value: cardName(undefined, match[3], t) })
  },
  {
    hint: " played ",
    re: PLAYED_RE,
    key: "played",
    values: (match, t) => ({ name: match[1], card: cardName(match[2], match[3], t) })
  },
  { hint: " timed out ", re: /^(.+) timed out and drew one card\.$/, key: "timedOut" },
  { hint: " auto-drew one card while away.", re: /^(.+) auto-drew one card while away\.$/, key: "autoDrewOneAway" },
  { hint: " auto-drew one card while disconnected.", re: /^(.+) auto-drew one card while disconnected\.$/, key: "autoDrewOne" },
  { hint: " drew one card.", re: /^(.+) drew one card\.$/, key: "drewOne" },
  { hint: " passed after drawing.", re: /^(.+) passed after drawing\.$/, key: "passed" },
  { hint: " called One.", re: /^(.+) called One\.$/, key: "calledOne" },
  { hint: " caught ", re: /^(.+) caught (.+)\.$/, key: "caught", values: (match) => ({ name: match[1], target: match[2] }) },
  { hint: " swapped hands with ", re: /^(.+) swapped hands with (.+)\.$/, key: "handsSwapped", values: (match) => ({ name: match[1], target: match[2] }) },
  { hint: " deflected ", re: /^(.+) deflected (\d+) cards? to (.+)\.$/, key: "deflected", values: (match) => ({ name: match[1], count: Number(match[2]), target: match[3] }) },
  { hint: " was skipped.", re: /^(.+) was skipped\.$/, key: "skipped" },
  { hint: "Active color is ", re: /^Active color is (red|yellow|green|blue|orange|cyan|purple|pink)\.$/, key: "activeColor", values: (match, t) => ({ color: t(`colors.${match[1]}`) }) },
  { hint: " drew two cards.", re: /^(.+) drew two cards\.$/, key: "drewTwo" },
  { hint: " stacked cards.", re: /^(.+) drew (\d+) stacked cards\.$/, key: "drewStacked", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " after Steal.", re: /^(.+) drew (\d+) cards after Steal\.$/, key: "drewAfterSteal", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " to find ", re: /^(.+) drew (\d+) cards to find (?:\d+ )?(red|yellow|green|blue|orange|cyan|purple|pink)(?: cards?)?\.$/, key: "drewForColor", values: (match, t) => ({ name: match[1], count: Number(match[2]), color: t(`colors.${match[3]}`) }) },
  { hint: " drew ", re: /^(.+) drew (\d+) cards\.$/, key: "drewCards", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " auto-played ", re: AUTO_PLAYED_RE, key: "chaosTimeskipPlayed", values: (match, t) => ({ name: match[1], card: cardName(match[2], match[3], t) }) },
  { hint: " auto-drew during Time Skip.", re: /^(.+) auto-drew during Time Skip\.$/, key: "chaosTimeskipDrew" },
  { hint: "'s Time Skip ", re: /^(.+)'s Time Skip returned the turn\.$/, key: "chaosTimeskipReturned" },
  { hint: " threw up ", re: /^(.+) threw up (\d+) cards?\.$/, key: "chaosThrowup", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " Nuke countdown ", re: /^(.+) took (\d+) Nuke countdown cards?\.$/, key: "chaosNukePenalty", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " busted out with ", re: /^(.+) busted out with (\d+) cards\.$/, key: "chaosBust", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " chose ", re: /^(.+) chose (.+) for (steal|favor)\.$/, key: "chaosChoseTarget", values: (match, t) => ({ name: match[1], target: match[2], value: cardName(undefined, match[3], t) }) },
  { hint: " received a card from ", re: /^(.+) received a card from (.+)\.$/, key: "chaosReceivedCard", values: (match) => ({ name: match[1], target: match[2] }) },
  { hint: " flipped the deck ", re: /^(.+) flipped the deck (\d+) times?\.$/, key: "flipped", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " won the round ", re: /^(.+) won the round with (\d+) points\.$/, key: "wonRound", values: (match) => ({ name: match[1], points: Number(match[2]) }) },
  { hint: " dealing started.", re: /^Round (\d+) dealing started\.$/, key: "dealingStarted", values: (match) => ({ number: Number(match[1]) }) },
  { hint: " started.", re: /^Round (\d+) started\.$/, key: "roundStarted", values: (match) => ({ number: Number(match[1]) }) },
  { hint: "fresh deck of ", re: /^A fresh deck of (\d+) cards was added to the draw pile\.$/, key: "freshDeckAdded", values: (match) => ({ count: Number(match[1]) }) },
  { hint: " players were skipped", re: /^(\d+) players were skipped by the batch\.$/, key: "batchSkipped", values: (match) => ({ count: Number(match[1]) }) },
  { hint: "Turn direction changed ", re: /^Turn direction changed (\d+) times\.$/, key: "batchReversed", values: (match) => ({ count: Number(match[1]) }) },
  { hint: " began dealing.", re: /^(.+) began dealing\.$/, key: "beganDealing" },
  { hint: " reshuffled the deck.", re: /^(.+) reshuffled the deck\.$/, key: "reshuffledRoundDeck" },
  { hint: " is now the dealer.", re: /^(.+) is now the dealer\.$/, key: "newDealer" },
  { hint: " lost the challenge ", re: /^(.+) lost the challenge and drew (\d+) cards\.$/, key: "lostChallenge", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " won the challenge.", re: /^(.+) won the challenge\.$/, key: "wonChallenge" },
  { hint: " took four cards.", re: /^(.+) took four cards\.$/, key: "tookFour" },
  { hint: " took ", re: /^(.+) took (\d+) cards\.$/, key: "tookCards", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " whether to challenge.", re: /^(.+) must choose whether to challenge\.$/, key: "mustChallenge" },
  { hint: " must choose: challenge", re: /^(.+) must choose: challenge, stack, or accept (\d+) cards\.$/, key: "mustChallengeStack", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " must stack or draw ", re: /^(.+) must stack or draw (\d+) cards\.$/, key: "mustStackOrDraw", values: (match) => ({ name: match[1], count: Number(match[2]) }) },
  { hint: " passed because ", re: /^(.+) passed because no cards were left\.$/, key: "passedEmpty" },
  { hint: " auto-passed while away.", re: /^(.+) auto-passed while away\.$/, key: "autoPassedAway" },
  { hint: " auto-passed while disconnected.", re: /^(.+) auto-passed while disconnected\.$/, key: "autoPassed" },
  { hint: " finished in place ", re: /^(.+) finished in place (\d+)\.$/, key: "lastStandFinished", values: (match) => ({ name: match[1], rank: Number(match[2]) }) },
  { hint: " finished last in Last Stand.", re: /^(.+) finished last in Last Stand\.$/, key: "lastStandLoser" },
  { hint: " joined the room.", re: /^(.+) joined the room\.$/, key: "joined" },
  { hint: " joined as a waiting player.", re: /^(.+) joined as a waiting player\.$/, key: "joinedWaiting" },
  { hint: " joined as a spectator.", re: /^(.+) joined as a spectator\.$/, key: "joinedSpectator" },
  { hint: " joined the next round.", re: /^(.+) joined the next round\.$/, key: "joinedNextRound" },
  { hint: " left the room.", re: /^(.+) left the room\.$/, key: "left" },
  { hint: " reconnected as a waiting player.", re: /^(.+) reconnected as a waiting player\.$/, key: "reconnectedWaiting" },
  { hint: " reconnected as a spectator.", re: /^(.+) reconnected as a spectator\.$/, key: "reconnectedSpectator" },
  { hint: " reconnected.", re: /^(.+) reconnected\.$/, key: "reconnected" },
  { hint: " disconnected.", re: /^(.+) disconnected\.$/, key: "disconnected" },
  { hint: " is away.", re: /^(.+) is away\.$/, key: "away" },
  { hint: " returned to the table.", re: /^(.+) returned to the table\.$/, key: "returned" },
  { hint: " is on auto play ", re: /^(.+) is on auto play until they reconnect\.$/, key: "autoPlay" },
  { hint: " is not ready.", re: /^(.+) is not ready\.$/, key: "notReady" },
  { hint: " is ready.", re: /^(.+) is ready\.$/, key: "ready" },
  { hint: " was kicked ", re: /^(.+) was kicked from the room\.$/, key: "kicked" },
  { hint: " is now the host.", re: /^(.+) is now the host\.$/, key: "newHost" }
];

export function translateLog(message: string, t: Translate): string {
  const exactKey = EXACT_LOG_KEYS.get(message);
  if (exactKey) {
    return t(`log.${exactKey}`, {});
  }

  for (let index = 0; index < PATTERNS.length; index += 1) {
    const pattern = PATTERNS[index]!;
    if (pattern.hint && !message.includes(pattern.hint)) {
      continue;
    }
    const match = message.match(pattern.re);
    if (match) {
      return t(`log.${pattern.key}`, pattern.values ? pattern.values(match, t) : { name: match[1] });
    }
  }

  // Unknown template (e.g. emotes like "Name: Hello!"), show as-is.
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
