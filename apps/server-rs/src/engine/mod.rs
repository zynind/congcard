//! The rules of the game. Every change goes through `Game`, which checks it and records what happened.
//!
//! `now` is set by the caller before each action, so a game never reads a clock itself.

mod auto;
mod chaos;
mod deal;
mod draw;
mod finish;
mod lobby;
mod one;
mod play;
mod swap;
#[cfg(all(test, not(feature = "replay")))]
mod tests;

use crate::cards::DeckRules;
use crate::settings::{Settings, Target};
use crate::types::*;
use crate::wire::{Enc, Wire};
use std::collections::VecDeque;
use std::rc::Rc;

pub const LOG_LIMIT: usize = 30;
pub const EVENT_LIMIT: usize = 32;

/// A single inflated ping report must not stretch the animations of the whole table.
const PING_LEAD_CAP_MS: i64 = 400;
const CHOICE_MS: i64 = 8_000;
const BOT_CHOICE_MS: i64 = 1_400;

pub struct Player {
    pub id: Id,
    pub nickname: Rc<str>,
    pub avatar: Avatar,
    pub seat: u32,
    pub score: u32,
    pub connected: bool,
    pub away: bool,
    pub is_host: bool,
    pub ready: bool,
    pub called_one: bool,
    pub auto_play: bool,
    pub is_bot: bool,
    pub busted: bool,
    pub missed_turns: u32,
    /// Place in a Last Stand or Chaos round; 0 while still playing.
    pub rank: u32,
    pub ping: i64,
    pub team: Option<u32>,
    pub hand: Vec<Card>,
    pub drawn: Option<CardId>,
    pub token: Token,
}

pub type Token = Inline<32>;

impl Player {
    fn is_available(&self) -> bool {
        self.connected && !self.away && self.rank == 0
    }

    /// Dealing by hand is a person's job; a bot would only run into the inactivity timer.
    fn can_deal(&self) -> bool {
        self.is_available() && !self.is_bot
    }

    fn lead_ping(&self) -> i64 {
        self.ping.min(PING_LEAD_CAP_MS)
    }

    /// Estimated time an action spent travelling here. Capped, so a false ping gains little.
    fn uplink_delay(&self) -> i64 {
        (self.lead_ping() + 1) / 2
    }

    fn choice_ms(&self) -> i64 {
        if self.is_bot { BOT_CHOICE_MS } else { CHOICE_MS }
    }

    pub fn ensure_interactive(&self) -> Res {
        if self.connected && !self.away { Ok(()) } else { fail("player_away", "You are away from the table.") }
    }

    fn ensure_in_round(&self) -> Res {
        if self.rank == 0 { Ok(()) } else { fail("round_finished", "You have already finished this round.") }
    }

    fn holds(&self, id: CardId) -> Option<&Card> {
        self.hand.iter().find(|card| card.id == id)
    }

    /// Finds a card by the text a client sent.
    fn find_card(&self, text: &str) -> Option<usize> {
        self.hand.iter().position(|card| card.id.text().as_str() == text)
    }
}

pub struct Viewer {
    pub id: Id,
    pub nickname: Rc<str>,
    pub avatar: Avatar,
    pub connected: bool,
    pub role: Role,
}

pub struct Challenge {
    kind: Val,
    offender: Id,
    challenger: Id,
    color: Color,
    amount: u32,
    /// Stays on the server until the challenge is answered.
    guilty: bool,
}

impl Wire for Challenge {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("kind", &self.kind);
            e.field("offenderId", &self.offender);
            e.field("challengerId", &self.challenger);
            e.field("declaredColor", &self.color);
            e.field("drawCount", &self.amount);
        });
    }
}

#[derive(Clone, Copy)]
pub struct Stack {
    kind: Val,
    target: Id,
    total: u32,
    color: Option<Color>,
    /// The player who can still be challenged for this stack, and the color they declared.
    challenge: Option<(Id, Color)>,
    /// Sent as `false` only once somebody has answered the stack.
    answered: bool,
    /// Emptied their hand, so they win once the penalty is drawn.
    winner: Option<Id>,
}

impl Wire for Stack {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("kind", &self.kind);
            e.field("targetPlayerId", &self.target);
            e.field("totalDraw", &self.total);
            e.opt("targetColor", self.color);
            if self.challenge.is_some() || self.answered {
                e.field("challengeable", &self.challenge.is_some());
            }
            if let Some((offender, color)) = self.challenge {
                e.field("offenderId", &offender);
                e.field("declaredColor", &color);
            }
            e.opt("roundWinnerId", self.winner);
        });
    }
}

pub struct Batch {
    id: u32,
    player: Id,
    cards: Vec<Card>,
    color: Option<Color>,
    starts: i64,
    interval: i64,
    resolves: i64,
    guilty: bool,
}

impl Wire for Batch {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("id", &self.id);
            e.field("playerId", &self.player);
            e.field("cards", self.cards.as_slice());
            e.opt("declaredColor", self.color);
            e.field("startsAt", &self.starts);
            e.field("cardIntervalMs", &self.interval);
            e.field("resolvesAt", &self.resolves);
        });
    }
}

names!(ChaosPhase {
    Opening = "opening", ChooseTarget = "chooseTarget", ChooseCard = "chooseCard", Reveal = "reveal",
    Sequence = "sequence", Autoplay = "autoplay", Countdown = "countdown", Detonating = "detonating",
});

#[derive(Clone)]
pub struct Chaos {
    id: u32,
    pub kind: Special,
    pub phase: ChaosPhase,
    actor: Id,
    pub target: Option<Id>,
    pub chooser: Option<Id>,
    eligible: Option<Vec<Id>>,
    affected: Option<Vec<Card>>,
    /// Cards played while a Nuke counts down.
    played: Option<Vec<Card>>,
    auto_targets: Option<Vec<Id>>,
    auto_index: usize,
    next_auto: Option<i64>,
    countdown_ends: Option<i64>,
    detonation_ends: Option<i64>,
    punished: Option<Id>,
    starts: i64,
    resolves: i64,
}

impl Chaos {
    pub fn is_peek_reveal(&self) -> bool {
        self.kind == Special::Peek && self.phase == ChaosPhase::Reveal
    }

    fn is_nuke_countdown(&self) -> bool {
        self.kind == Special::Nuke && self.phase == ChaosPhase::Countdown
    }

    /// Everything but the cards that only the chooser may see.
    pub fn put_shared(&self, e: &mut Enc, game: &Game) {
        e.field("id", &self.id);
        e.field("kind", &self.kind);
        e.field("phase", &self.phase);
        e.field("actorId", &self.actor);
        e.opt("targetId", self.target);
        e.opt("chooserId", self.chooser);
        e.opt("eligibleTargetIds", self.eligible.as_deref());
        if self.is_peek_reveal() {
            e.key("revealedHands");
            e.map(|e| {
                for player in game.active().map(|index| &game.players[index]) {
                    e.key(player.id.as_str());
                    put_selectable(e, &player.hand);
                }
            });
        }
        e.opt("affectedCards", self.affected.as_deref());
        e.opt("collectedCards", self.played.as_deref());
        e.opt("autoTargetIds", self.auto_targets.as_deref());
        e.opt("countdownEndsAt", self.countdown_ends);
        e.opt("detonationEndsAt", self.detonation_ends);
        e.opt("punishedPlayerId", self.punished);
        e.field("startsAt", &self.starts);
        e.field("resolvesAt", &self.resolves);
    }
}

pub fn put_selectable(e: &mut Enc, hand: &[Card]) {
    e.list(hand, |e, card| {
        e.map(|e| {
            e.field("id", &card.id);
            e.field("trackingId", &card.id);
            put_face(e, card.face, card.side());
        });
    });
}

pub struct HandSwap {
    id: u32,
    rotate: bool,
    moving: bool,
    actor: Id,
    target: Option<Id>,
    eligible: Option<Vec<Id>>,
    starts: i64,
    resolves: i64,
}

impl Wire for HandSwap {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("id", &self.id);
            e.field("kind", if self.rotate { "rotate" } else { "swap" });
            e.field("phase", if self.moving { "moving" } else { "chooseTarget" });
            e.field("actorId", &self.actor);
            e.opt("targetId", self.target);
            e.opt("eligibleTargetIds", self.eligible.as_deref());
            e.field("startsAt", &self.starts);
            e.field("resolvesAt", &self.resolves);
        });
    }
}

names!(Reason {
    Turn = "turn", Penalty = "penalty", Challenge = "challenge", Catch = "catch", Timeout = "timeout",
    Autoplay = "autoplay", Opening = "opening", ColorHunt = "colorHunt",
});
names!(DrawMode { Choice = "choice", Manual = "manual", Auto = "auto" });

/// What happens once the last card of a draw has settled.
#[derive(Clone, Copy)]
enum Then {
    /// The card just drawn may be played.
    Turn {
        automated: bool,
    },
    FinishChaos {
        actor: Id,
    },
    NextTurn {
        offender: Option<Id>,
        keep_one: bool,
    },
    Win(Id),
}

pub struct Draw {
    pub player: Id,
    reason: Reason,
    mode: DrawMode,
    drawn: u32,
    /// Fixed draws count down to their total; a color hunt counts matches instead.
    total: Option<u32>,
    color: Option<Color>,
    required: Option<u32>,
    matches: u32,
    revealed: Vec<Card>,
    deadline: Option<i64>,
    settles: Option<i64>,
    reveal: Option<Reveal>,
    then: Then,
}

struct Reveal {
    id: u32,
    index: u32,
    starts: i64,
    card: Card,
}

const REVEAL_MS: i64 = 260;
const REVEAL_FACE_AT_MS: i64 = 80;

impl Draw {
    /// The drawer sees the cards. Everybody else sees their backs, which only Flip cards have.
    pub fn put_for(&self, e: &mut Enc, own: bool) {
        let visible = |card: &Card| match card.back {
            _ if own => Some((card.face, card.side())),
            Some(back) => Some((back.hidden, Some(back.side.other()))),
            None => None,
        };
        e.map(|e| {
            e.field("playerId", &self.player);
            e.field("reason", &self.reason);
            e.field("mode", &self.mode);
            e.field("drawnCount", &self.drawn);
            e.opt("totalCount", self.total);
            e.opt("targetColor", self.color);
            e.opt("requiredMatches", self.required);
            if self.reason == Reason::ColorHunt {
                e.field("matchesFound", &self.matches);
            }
            e.opt("deadline", self.deadline);
            if self.revealed.first().is_some_and(|card| visible(card).is_some()) {
                e.key("revealedCards");
                e.list_header(self.revealed.len());
                for (face, side) in self.revealed.iter().filter_map(visible) {
                    e.map(|e| put_face(e, face, side));
                }
            }
            e.opt("settlesAt", self.settles);
            if let Some(reveal) = &self.reveal {
                e.key("reveal");
                e.map(|e| {
                    e.field("id", &reveal.id);
                    e.field("index", &reveal.index);
                    e.field("startsAt", &reveal.starts);
                    e.field("revealsAt", &(reveal.starts + REVEAL_FACE_AT_MS));
                    e.field("resolvesAt", &(reveal.starts + REVEAL_MS));
                    if let Some((face, side)) = visible(&reveal.card) {
                        e.key("visibleCard");
                        e.map(|e| put_face(e, face, side));
                    }
                });
            }
        });
    }
}

pub struct Flipping {
    id: u32,
    player: Id,
    from: Side,
    to: Side,
    times: Vec<i64>,
    resolves: i64,
    opening: bool,
}

impl Wire for Flipping {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("id", &self.id);
            e.field("playerId", &self.player);
            e.field("fromSide", &self.from);
            e.field("toSide", &self.to);
            e.field("transitionTimes", self.times.as_slice());
            e.field("resolvesAt", &self.resolves);
            e.opt("opening", self.opening.then_some(true));
        });
    }
}

names!(Stage { ShuffleChoice = "shuffleChoice", Manual = "manual", Auto = "auto", Opening = "opening" });

pub struct Deal {
    dealer: Option<Id>,
    first: Id,
    stage: Stage,
    hand_size: usize,
    ready: usize,
    total: usize,
    deadline: Option<i64>,
    event: Option<DealEvent>,
}

struct DealEvent {
    id: u32,
    kind: DealKind,
    starts: i64,
    resolves: i64,
}

enum DealKind {
    Shuffle {
        player: Id,
    },
    /// Cards on their way to `targets`; the first `landed` have arrived.
    Cards {
        targets: Vec<Id>,
        cards: Vec<Card>,
        landed: usize,
        interval: i64,
    },
    Opening {
        card: Card,
    },
}

impl Wire for Deal {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.opt("dealerPlayerId", self.dealer);
            e.field("firstPlayerId", &self.first);
            e.field("stage", &self.stage);
            e.field("cardsPerPlayer", &self.hand_size);
            e.field("readyPlayerCount", &self.ready);
            e.field("totalPlayerCount", &self.total);
            e.opt("inactivityDeadline", self.deadline);
            e.opt("event", self.event.as_ref());
        });
    }
}

impl Wire for DealEvent {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("id", &self.id);
            match &self.kind {
                DealKind::Shuffle { player } => {
                    e.field("kind", "shuffle");
                    e.field("playerId", player);
                }
                DealKind::Cards { targets, interval, .. } => {
                    e.field("kind", "deal");
                    e.field("targetPlayerIds", targets.as_slice());
                    e.field("cardIntervalMs", interval);
                }
                DealKind::Opening { card } => {
                    e.field("kind", "opening");
                    e.field("card", card);
                }
            }
            e.field("startsAt", &self.starts);
            e.field("resolvesAt", &self.resolves);
        });
    }
}

pub struct OneWindow {
    player: Id,
    opens: i64,
    deadline: i64,
}

struct OneCall {
    player: Id,
    effective: i64,
    resolves: i64,
}

struct OneCatch {
    catcher: Id,
    target: Id,
    effective: i64,
    resolves: i64,
}

/// What a bot will do in the current One window.
struct BotPlan {
    bot: Id,
    call: bool,
    at: i64,
}

pub struct Placement {
    player: Id,
    rank: u32,
    finished: i64,
    is_loser: bool,
}

impl Wire for Placement {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("playerId", &self.player);
            e.field("rank", &self.rank);
            e.field("finishedAt", &self.finished);
            e.opt("isLoser", self.is_loser.then_some(true));
        });
    }
}

pub struct RoundScore {
    winner: Id,
    team: Option<u32>,
    total: u32,
    is_game_end: bool,
    players: Vec<HandScore>,
}

struct HandScore {
    player: Id,
    cards: usize,
    numbers: u32,
    actions: u32,
    wilds: u32,
}

impl Wire for RoundScore {
    fn put(&self, e: &mut Enc) {
        e.map(|e| {
            e.field("winnerId", &self.winner);
            e.opt("winnerTeam", self.team);
            e.field("total", &self.total);
            e.field("isGameEnd", &self.is_game_end);
            e.key("players");
            e.list(&self.players, |e, hand| {
                e.map(|e| {
                    e.field("playerId", &hand.player);
                    e.field("cardCount", &hand.cards);
                    e.field("handValue", &(hand.numbers + hand.actions + hand.wilds));
                    e.field("numberPoints", &hand.numbers);
                    e.field("actionPoints", &hand.actions);
                    e.field("wildPoints", &hand.wilds);
                });
            });
        });
    }
}

/// The newest entries, already encoded because they never change again.
pub struct History {
    entries: VecDeque<(u32, Vec<u8>)>,
    limit: usize,
}

impl History {
    fn new(limit: usize) -> Self {
        Self { entries: VecDeque::new(), limit }
    }

    fn push(&mut self, seq: u32, fill: impl FnOnce(&mut Enc)) {
        let mut e = Enc::default();
        if self.entries.len() == self.limit
            && let Some((_, buffer)) = self.entries.pop_front()
        {
            e.buf = buffer;
            e.buf.clear();
        }
        e.map(fill);
        self.entries.push_back((seq, e.buf));
    }

    pub fn last_seq(&self) -> u32 {
        self.entries.back().map_or(0, |(seq, _)| *seq)
    }

    /// Entries newer than `known`, up to and including `last`, oldest first.
    pub fn between(&self, known: u32, last: u32) -> impl ExactSizeIterator<Item = &[u8]> {
        let index = |seq| self.entries.partition_point(|(entry, _)| *entry <= seq);
        self.entries.range(index(known)..index(last)).map(|(_, bytes)| bytes.as_slice())
    }
}

names!(Log {
    Room = "room", Play = "play", Batch = "batch", Deal = "deal", Draw = "draw", Skip = "skip", Reverse = "reverse",
    Wild = "wild", Challenge = "challenge", One = "one", Round = "round",
});

names!(Show {
    CardPlayed = "cardPlayed", Draw = "draw", Penalty = "penalty", Skip = "skip", Reverse = "reverse", Wild = "wild",
    Stack = "stack", Batch = "batch", Challenge = "challenge", One = "one", Catch = "catch", Deal = "deal",
    Shuffle = "shuffle", Flip = "flip", Chaos = "chaos", ChaosBust = "chaosBust", HandSwap = "handSwap",
    HandRotate = "handRotate", Deflect = "deflect", Pause = "pause", Resume = "resume", RoundEnd = "roundEnd",
});

/// Something every client animates.
struct Event {
    kind: Show,
    chain: Option<u32>,
    actor: Option<Id>,
    targets: Option<Vec<Id>>,
    value: Option<Val>,
    chaos: Option<(Special, ChaosPhase)>,
    color: Option<Color>,
    amount: Option<usize>,
    level: Option<usize>,
    time: Option<(i64, i64)>,
}

impl Event {
    const fn new(kind: Show) -> Self {
        Self {
            kind,
            chain: None,
            actor: None,
            targets: None,
            value: None,
            chaos: None,
            color: None,
            amount: None,
            level: None,
            time: None,
        }
    }
}

const SHUFFLE_MS: i64 = 1_800;

impl Show {
    const fn duration(self) -> i64 {
        match self {
            Self::Penalty | Self::Stack | Self::Deflect | Self::RoundEnd | Self::ChaosBust => 2_000,
            Self::Skip | Self::Reverse | Self::Wild | Self::Challenge | Self::One | Self::Catch | Self::Flip => 1_600,
            Self::Shuffle => SHUFFLE_MS,
            _ => 900,
        }
    }
}

pub struct Game {
    pub now: i64,
    pub code: String,
    pub phase: Phase,
    pub settings: Settings,
    /// The settings as every snapshot carries them.
    pub settings_wire: Vec<u8>,
    /// Seat limit to restore when teams are switched off again.
    max_players_before_teams: Option<u32>,
    randomize_flip_pairs: bool,
    /// Always in seat order.
    pub players: Vec<Player>,
    pub viewers: Vec<Viewer>,
    /// The next card to draw is the last one.
    pub draw_pile: Vec<Card>,
    pub discard: Vec<Card>,
    pub active_color: Option<Color>,
    pub clockwise: bool,
    current_seat: u32,
    pub turn_deadline: Option<i64>,
    pub challenge: Option<Challenge>,
    pub stack: Option<Stack>,
    pub batch: Option<Batch>,
    pub chaos: Option<Chaos>,
    pub swap: Option<HandSwap>,
    pub draw: Option<Draw>,
    pub flip_side: Option<Side>,
    pub flipping: Option<Flipping>,
    pub deal: Option<Deal>,
    pub paused: bool,
    one_window: Option<OneWindow>,
    one_call: Option<OneCall>,
    one_catch: Option<OneCatch>,
    bot_plan: Option<BotPlan>,
    pub round: u32,
    pub seq: u32,
    pub log: History,
    pub events: History,
    event_seq: u32,
    pub round_winner: Option<Id>,
    pub game_winner: Option<Id>,
    pub placements: Vec<Placement>,
    pub round_score: Option<RoundScore>,
    /// When an automatic move was first due; it follows after a short delay.
    auto_pending: Option<i64>,
    deal_seq: u32,
    flip_seq: u32,
    draw_seq: u32,
}

impl Game {
    pub fn new(code: String, settings: Settings, randomize_flip_pairs: bool) -> Self {
        let mut game = Self {
            now: 0,
            code,
            phase: Phase::Lobby,
            settings_wire: Vec::new(),
            max_players_before_teams: None,
            randomize_flip_pairs,
            players: Vec::new(),
            viewers: Vec::new(),
            draw_pile: Vec::new(),
            discard: Vec::new(),
            active_color: None,
            clockwise: true,
            current_seat: 0,
            turn_deadline: None,
            challenge: None,
            stack: None,
            batch: None,
            chaos: None,
            swap: None,
            draw: None,
            flip_side: None,
            flipping: None,
            deal: None,
            paused: false,
            one_window: None,
            one_call: None,
            one_catch: None,
            bot_plan: None,
            round: 0,
            seq: 0,
            log: History::new(LOG_LIMIT),
            events: History::new(EVENT_LIMIT),
            event_seq: 0,
            round_winner: None,
            game_winner: None,
            placements: Vec::new(),
            round_score: None,
            auto_pending: None,
            deal_seq: 0,
            flip_seq: 0,
            draw_seq: 0,
            settings,
        };
        game.encode_settings();
        game
    }

    /// Must follow every change of `settings`.
    fn encode_settings(&mut self) {
        let mut e = Enc::default();
        self.settings.put(&mut e);
        self.settings_wire = e.buf;
    }

    fn deck_rules(&self) -> DeckRules {
        DeckRules {
            mode: self.settings.mode,
            chaos_percent: self.settings.chaos_percent(),
            randomize_flip_pairs: self.randomize_flip_pairs,
        }
    }

    // ----- Records -----

    fn emit(&mut self, event: Event) {
        self.event_seq += 1;
        let seq = self.event_seq;
        let (starts, resolves) = event.time.unwrap_or((self.now, self.now + event.kind.duration()));
        self.events.push(seq, |e| {
            e.field("kind", &event.kind);
            e.opt("chainId", event.chain);
            e.opt("actorId", event.actor);
            e.opt("targetIds", event.targets.as_deref());
            e.opt("cardValue", event.value);
            if let Some((kind, phase)) = event.chaos {
                e.field("chaosKind", &kind);
                e.field("phase", &phase);
            }
            e.opt("color", event.color);
            e.opt("amount", event.amount);
            e.opt("level", event.level);
            e.field("id", &seq);
            e.field("seq", &seq);
            e.field("startsAt", &starts);
            e.field("resolvesAt", &resolves);
        });
    }

    fn log(&mut self, kind: Log, message: &str) {
        self.seq += 1;
        let (seq, now) = (self.seq, self.now);
        self.log.push(seq, |e| {
            e.field("seq", &seq);
            e.field("type", &kind);
            e.field("message", message);
            e.field("at", &now);
        });
    }

    fn log_with(&mut self, kind: Log, message: &str, event: Event) {
        self.log(kind, message);
        self.emit(event);
    }

    fn name(&self, player: usize) -> &str {
        &self.players[player].nickname
    }

    // ----- Seats -----

    pub fn find(&self, id: Id) -> Option<usize> {
        self.players.iter().position(|player| player.id == id)
    }

    pub fn player(&self, id: Id) -> Res<usize> {
        self.find(id).map_or_else(|| fail("player_not_found", "Player was not found."), Ok)
    }

    fn find_seat(&self, seat: u32) -> Option<usize> {
        self.players.iter().position(|player| player.seat == seat)
    }

    fn at_seat(&self, seat: u32) -> Res<usize> {
        self.find_seat(seat).map_or_else(|| fail("player_not_found", "Player was not found."), Ok)
    }

    /// Whose turn it is. A player who finished hands the seat on.
    fn current(&mut self) -> Res<usize> {
        let player = self.at_seat(self.current_seat)?;
        if self.players[player].rank == 0 {
            return Ok(player);
        }
        self.current_seat = self.seat_after(self.players[player].seat, 1);
        self.at_seat(self.current_seat)
    }

    pub fn current_id(&mut self) -> Option<Id> {
        if self.phase != Phase::Playing || self.active().next().is_none() {
            return None;
        }
        let player = self.current().ok()?;
        Some(self.players[player].id)
    }

    fn is_last_stand(&self) -> bool {
        self.settings.target == Target::LastStand
    }

    /// Players who are still in the round.
    pub fn active(&self) -> impl DoubleEndedIterator<Item = usize> + Clone + '_ {
        let knocks_out = self.phase == Phase::Playing && (self.is_last_stand() || self.settings.mode == Mode::Chaos);
        (0..self.players.len()).filter(move |index| !knocks_out || self.players[*index].rank == 0)
    }

    /// The only player left in the round, if there is exactly one.
    fn last_active(&self) -> Option<usize> {
        let mut active = self.active();
        active.next().filter(|_| active.next().is_none())
    }

    fn active_ids(&self) -> Vec<Id> {
        self.active().map(|index| self.players[index].id).collect()
    }

    fn seat_after(&self, seat: u32, steps: usize) -> u32 {
        let seats = self.active().map(|index| self.players[index].seat);
        let count = seats.clone().count();
        if count == 0 {
            return self.players.first().map_or(0, |player| player.seat);
        }
        let next = match seats.clone().position(|item| item == seat) {
            Some(index) if self.clockwise => seats.clone().nth((index + steps) % count),
            Some(index) => seats.clone().nth((index + count * steps - steps) % count),
            None if self.clockwise => seats.clone().find(|item| *item > seat).or_else(|| seats.clone().next()),
            None => seats.clone().rfind(|item| *item < seat).or_else(|| seats.clone().next_back()),
        };
        next.unwrap_or(0)
    }

    /// The next player who has not finished, whatever the mode.
    fn neighbour(&self, from: Id, clockwise: bool) -> Option<Id> {
        let seated = self.players.iter().filter(|player| player.rank == 0);
        let count = seated.clone().count();
        let index = seated.clone().position(|player| player.id == from)?;
        let next = (index + if clockwise { 1 } else { count - 1 }) % count;
        (count > 1).then(|| seated.clone().nth(next).map(|player| player.id))?
    }

    fn next_available_seat(&self, seat: u32) -> u32 {
        let seats =
            self.active().filter(|index| self.players[*index].is_available()).map(|index| self.players[index].seat);
        let next = if self.clockwise {
            seats.clone().find(|item| *item > seat).or_else(|| seats.clone().next())
        } else {
            seats.clone().rfind(|item| *item < seat).or_else(|| seats.clone().next_back())
        };
        next.unwrap_or(seat)
    }

    fn next_opponent_with_cards(&self, player: usize) -> Res<Option<usize>> {
        let mut seat = self.players[player].seat;
        for _ in 1..self.active().count() {
            seat = self.seat_after(seat, 1);
            let target = self.at_seat(seat)?;
            if target != player && !self.players[target].hand.is_empty() {
                return Ok(Some(target));
            }
        }
        Ok(None)
    }

    fn highest_ping(&self, counts: impl Fn(&Player) -> bool) -> i64 {
        self.players.iter().filter(|player| counts(player)).map(Player::lead_ping).max().unwrap_or(0)
    }

    /// Time for the slowest player to hear about an animation before it starts.
    fn sync_lead(&self, least: i64, extra: i64, counts: impl Fn(&Player) -> bool) -> i64 {
        least.max((self.highest_ping(counts) + 1) / 2 + extra)
    }

    // ----- Turn state -----

    fn advance_turn(&mut self, skipped: usize) -> Res {
        self.current_seat = self.seat_after(self.current_seat, skipped + 1);
        self.auto_pending = None;
        self.set_turn_deadline()
    }

    fn stop_turn(&mut self) {
        self.turn_deadline = None;
        self.auto_pending = None;
    }

    fn nuke_counts_down(&self) -> bool {
        self.chaos.as_ref().is_some_and(Chaos::is_nuke_countdown)
    }

    fn effect_blocks(&self) -> bool {
        self.swap.is_some() || self.chaos.as_ref().is_some_and(|chaos| !chaos.is_nuke_countdown())
    }

    /// Something is moving, and the turn goes on only when it has landed.
    fn is_busy(&self) -> bool {
        self.batch.is_some() || self.flipping.is_some() || self.draw.is_some() || self.effect_blocks()
    }

    fn turn_ends_at(&self) -> i64 {
        self.now + i64::from(self.settings.turn_timeout) * 1000
    }

    fn set_turn_deadline(&mut self) -> Res {
        if self.is_busy() {
            self.turn_deadline = None;
        } else if !self.sync_pause()?.0 {
            self.turn_deadline = Some(self.turn_ends_at());
        }
        Ok(())
    }

    fn has_two_available_players(&self) -> bool {
        let present = self.players.iter().filter(|player| player.connected && !player.away);
        // Someone who already finished still watches the end of a round, so they keep the bots playing.
        let person_present = present.clone().any(|player| !player.is_bot);
        let has_bot = self.players.iter().any(|player| player.is_bot);
        present.filter(|player| player.rank == 0).count() >= 2 && (person_present || !has_bot)
    }

    /// Pauses or resumes as players leave and return. Returns whether the game is paused and whether that changed.
    fn sync_pause(&mut self) -> Res<(bool, bool)> {
        let last_stand_ends = self.is_last_stand()
            && self.active().count() <= 1
            && (self.challenge.is_some()
                || self.stack.is_some()
                || self.draw.is_some()
                || self.chaos.is_some()
                || self.swap.is_some());
        if self.phase != Phase::Playing || last_stand_ends {
            return Ok((false, std::mem::take(&mut self.paused)));
        }

        if !self.has_two_available_players() {
            let changed = !self.paused || self.turn_deadline.is_some();
            if !self.paused {
                let message = "Game paused until at least two active players return.";
                self.log_with(Log::Room, message, Event::new(Show::Pause));
            }
            self.paused = true;
            self.turn_deadline = None;
            return Ok((true, changed));
        }

        if !self.paused {
            return Ok((false, false));
        }
        self.paused = false;
        let current = self.current()?;
        // A running effect moves the seat itself, and a penalty or challenge belongs to its target even while absent.
        let seat_is_bound = self.is_busy() || self.stack.is_some() || self.challenge.is_some();
        if !seat_is_bound && !self.players[current].is_available() {
            self.players[current].drawn = None;
            self.current_seat = self.next_available_seat(self.current_seat);
        }
        self.turn_deadline = Some(self.turn_ends_at());
        if let Some(swap) = &mut self.swap {
            // A choice cut short by the pause gets its full time again.
            if !swap.moving {
                swap.resolves = self.now + CHOICE_MS;
            }
            self.turn_deadline = (!swap.moving).then_some(swap.resolves);
        }
        self.log_with(Log::Room, "Game resumed.", Event::new(Show::Resume));
        Ok((false, true))
    }

    // ----- Guards -----

    fn ensure_playing(&self) -> Res {
        if self.phase == Phase::Playing { Ok(()) } else { fail("not_playing", "The game is not currently playing.") }
    }

    fn ensure_not_paused(&mut self) -> Res {
        if self.sync_pause()?.0 {
            return fail("game_paused", "The game is paused until at least two active players return.");
        }
        Ok(())
    }

    fn ensure_no_challenge(&self) -> Res {
        if self.challenge.is_some() {
            return fail("pending_challenge", "Resolve the Wild Draw Four challenge first.");
        }
        Ok(())
    }

    fn ensure_nothing_moves(&self) -> Res {
        if self.batch.is_some() {
            return fail("batch_in_progress", "Wait for the current batch to finish.");
        }
        if self.flipping.is_some() {
            return fail("flip_in_progress", "Wait for the current Flip transition to finish.");
        }
        if self.draw.is_some() {
            return fail("draw_in_progress", "Wait for the current draw reveal to finish.");
        }
        Ok(())
    }

    fn ensure_no_effect(&self) -> Res {
        if self.swap.is_some() {
            return fail("hand_swap_pending", "Wait for the hands to finish moving.");
        }
        if self.effect_blocks() {
            return fail("chaos_pending", "Wait for the Chaos card to resolve.");
        }
        Ok(())
    }

    /// The checks every turn action starts with.
    fn ensure_turn_actions(&mut self) -> Res {
        self.ensure_playing()?;
        self.ensure_no_one_claim()?;
        self.ensure_nothing_moves()?;
        self.ensure_no_effect()?;
        self.ensure_not_paused()
    }

    // ----- Colors -----

    fn colors(&self) -> [Color; 4] {
        if self.settings.mode == Mode::Flip && self.flip_side == Some(Side::Dark) { Color::DARK } else { Color::LIGHT }
    }

    fn top(&self) -> Res<Card> {
        self.discard.last().copied().map_or_else(|| fail("missing_discard", "Discard pile is empty."), Ok)
    }

    /// Length of the run of equal values on top of the pile, which makes animations louder.
    fn run_level(&self, value: Val) -> usize {
        self.discard.iter().rev().take(8).take_while(|card| card.value() == value).count().max(1)
    }

    pub fn put_one_window(&self, e: &mut Enc) {
        if let Some(window) = &self.one_window {
            e.map(|e| {
                e.field("playerId", &window.player);
                e.field("opensAt", &window.opens);
                e.field("deadline", &window.deadline);
                if let Some(call) = self.one_call.as_ref().filter(|call| call.player == window.player) {
                    e.field("callPending", &true);
                    e.field("callResolvesAt", &call.resolves);
                }
            });
        }
    }

    pub fn draw_pile_count(&self) -> usize {
        let on_the_way = match self.deal.as_ref().and_then(|deal| deal.event.as_ref()) {
            Some(DealEvent { kind: DealKind::Cards { cards, landed, .. }, .. }) => cards.len() - landed,
            _ => 0,
        };
        self.draw_pile.len() + on_the_way
    }
}
