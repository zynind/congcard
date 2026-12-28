//! What each client sees of a game, as a full snapshot or as the difference to the frame it already has.

use crate::engine::{Game, Player, Token, put_selectable};
use crate::types::*;
use crate::wire::{Enc, Wire};
use std::cmp::Ordering;
use std::rc::Rc;
use unicode_normalization::UnicodeNormalization;
use unicode_normalization::char::is_combining_mark;

/// Everything the snapshots of one moment are made of.
#[derive(Default)]
pub struct Frame {
    /// Counts up per room; 0 for a snapshot that no delta may build on.
    pub id: u32,
    now: i64,
    seq: u32,
    slots: Slots,
    seats: Vec<Seat>,
    viewers: Vec<(Id, Role)>,
    shown: Shown,
    chooser: Option<Id>,
    drawer: Option<Id>,
    last_log: u32,
    last_event: u32,
}

/// Encoded fields, compared as bytes to find out what changed.
#[derive(Default)]
struct Slots {
    e: Enc,
    ends: Vec<usize>,
    /// Bit per slot without a value, which holds `nil`.
    absent: u64,
}

/// Slots from here on depend on who is looking.
const CHAOS: usize = 24;
const CHAOS_CHOOSER: usize = 25;
const DRAW: usize = 26;
const DRAW_OWN: usize = 27;

impl Slots {
    fn clear(&mut self) {
        self.e.clear();
        self.ends.clear();
        self.absent = 0;
    }

    /// `fill` writes nothing if there is no value.
    fn add(&mut self, key: &str, fill: impl FnOnce(&mut Enc)) {
        self.e.key(key);
        let start = self.e.buf.len();
        fill(&mut self.e);
        if self.e.buf.len() == start {
            self.e.nil();
            self.absent |= 1 << self.ends.len();
        }
        self.ends.push(self.e.buf.len());
    }

    fn opt(&mut self, key: &str, value: Option<&impl Wire>) {
        self.add(key, |e| {
            if let Some(value) = value {
                value.put(e);
            }
        });
    }

    fn get(&self, slot: usize) -> &[u8] {
        let start = if slot == 0 { 0 } else { self.ends[slot - 1] };
        &self.e.buf[start..self.ends[slot]]
    }

    fn put_present(&self, e: &mut Enc, slot: usize) {
        if self.absent >> slot & 1 == 0 {
            e.raw(self.get(slot));
        }
    }
}

/// Which side of their cards players show to everybody else.
#[derive(Clone, Copy, Default, PartialEq)]
enum Shown {
    #[default]
    Nothing,
    /// A Peek card reveals all hands.
    Faces,
    /// Flip cards have a face on their back.
    Backs,
}

#[derive(Default)]
struct Seat {
    id: Id,
    public: [Field; FIELDS.len()],
    /// Empty while cards are dealt.
    hand: Vec<Card>,
    drawn: Option<CardId>,
    token: Token,
}

const FIELDS: [&str; 17] = [
    "nickname",
    "avatarId",
    "seat",
    "cardCount",
    "score",
    "connected",
    "away",
    "isHost",
    "ready",
    "calledOne",
    "autoPlay",
    "missedDisconnectedTurns",
    "ping",
    "finishedRank",
    "chaosBusted",
    "team",
    "isBot",
];

#[derive(Default, PartialEq)]
enum Field {
    #[default]
    Absent,
    Flag(bool),
    Number(i64),
    Name(Rc<str>),
    Avatar(Avatar),
}

impl Wire for Field {
    fn put(&self, e: &mut Enc) {
        match self {
            Self::Absent => e.nil(),
            Self::Flag(value) => value.put(e),
            Self::Number(value) => value.put(e),
            Self::Name(value) => e.str(value),
            Self::Avatar(value) => value.put(e),
        }
    }
}

fn public_fields(player: &Player) -> [Field; FIELDS.len()] {
    use Field::*;
    let only_true = |value: bool| if value { Flag(true) } else { Absent };
    [
        Name(player.nickname.clone()),
        Avatar(player.avatar),
        Number(player.seat.into()),
        Number(player.hand.len() as i64),
        Number(player.score.into()),
        Flag(player.connected),
        Flag(player.away),
        Flag(player.is_host),
        Flag(player.ready),
        Flag(player.called_one),
        Flag(player.auto_play),
        Number(player.missed_turns.into()),
        Number(player.ping),
        if player.rank > 0 { Number(player.rank.into()) } else { Absent },
        only_true(player.busted),
        player.team.map_or(Absent, |team| Number(team.into())),
        only_true(player.is_bot),
    ]
}

/// The private part of a snapshot.
enum Me<'a> {
    Player(&'a Seat),
    Viewer(Role),
    Nobody,
}

impl PartialEq for Me<'_> {
    /// Leaves out what everybody sees of a player, because everybody is told when it changes.
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Player(a), Self::Player(b)) => {
                (a.id, &a.hand, a.drawn, &a.token) == (b.id, &b.hand, b.drawn, &b.token)
            }
            (Self::Viewer(a), Self::Viewer(b)) => a == b,
            (Self::Nobody, Self::Nobody) => true,
            _ => false,
        }
    }
}

impl Frame {
    /// Reuses the buffers of an older frame.
    pub fn capture(&mut self, game: &mut Game, id: u32) {
        let current = game.current_id();
        let game = &*game;
        self.id = id;
        self.now = game.now;
        self.seq = game.seq;
        self.last_log = game.log.last_seq();
        self.last_event = game.events.last_seq();
        self.shown = match &game.chaos {
            Some(chaos) if chaos.is_peek_reveal() => Shown::Faces,
            _ if game.settings.mode == Mode::Flip && game.phase == Phase::Playing => Shown::Backs,
            _ => Shown::Nothing,
        };
        self.capture_seats(game);
        self.viewers.clear();
        self.viewers.extend(game.viewers.iter().map(|viewer| (viewer.id, viewer.role)));

        let slots = &mut self.slots;
        slots.clear();
        slots.add("phase", |e| game.phase.put(e));
        slots.add("settings", |e| e.buf.extend_from_slice(&game.settings_wire));
        slots.add("viewers", |e| put_viewers(e, game));
        slots.add("direction", |e| e.int(if game.clockwise { 1 } else { -1 }));
        slots.add("roundNumber", |e| game.round.put(e));
        slots.add("drawPileCount", |e| game.draw_pile_count().put(e));
        slots.opt("discardTop", game.discard.last());
        slots.opt("activeColor", game.active_color.as_ref());
        slots.opt("currentPlayerId", current.as_ref());
        slots.opt("turnDeadline", game.turn_deadline.as_ref());
        slots.opt("pendingChallenge", game.challenge.as_ref());
        slots.opt("pendingStack", game.stack.as_ref());
        slots.opt("pendingHandSwap", game.swap.as_ref());
        slots.opt("pendingBatchPlay", game.batch.as_ref());
        slots.opt("flipSide", game.flip_side.as_ref());
        slots.opt("pendingFlip", game.flipping.as_ref());
        slots.opt("roundDeal", game.deal.as_ref());
        slots.opt("pauseReason", game.paused.then_some(&"notEnoughAvailablePlayers"));
        slots.add("oneWindow", |e| game.put_one_window(e));
        slots.add("drawPileBack", |e| {
            if game.settings.mode == Mode::Flip
                && game.phase != Phase::Lobby
                && let Some(back) = game.draw_pile.last().and_then(|card| card.back)
            {
                e.map(|e| put_back(e, back));
            }
        });
        slots.opt("roundWinnerId", game.round_winner.as_ref());
        slots.opt("gameWinnerId", game.game_winner.as_ref());
        slots.add("lastStandPlacements", |e| {
            if !game.placements.is_empty() {
                game.placements.as_slice().put(e);
            }
        });
        slots.opt("roundScore", game.round_score.as_ref());

        let chaos = game.chaos.as_ref();
        let target = chaos.and_then(|chaos| game.find(chaos.chooser.and(chaos.target)?));
        self.chooser = target.and(chaos).and_then(|chaos| chaos.chooser);
        slots.add("pendingChaos", |e| {
            if let Some(chaos) = chaos {
                e.map(|e| chaos.put_shared(e, game));
            }
        });
        slots.add("pendingChaos", |e| {
            if let (Some(chaos), Some(target)) = (chaos, target) {
                e.map(|e| {
                    chaos.put_shared(e, game);
                    e.key("selectableCards");
                    put_selectable(e, &game.players[target].hand);
                });
            }
        });

        self.drawer = game.draw.as_ref().map(|draw| draw.player);
        for own in [false, true] {
            slots.add("pendingDraw", |e| {
                if let Some(draw) = &game.draw {
                    draw.put_for(e, own);
                }
            });
        }
        debug_assert_eq!(slots.ends.len(), DRAW_OWN + 1);
    }

    fn capture_seats(&mut self, game: &Game) {
        self.seats.resize_with(game.players.len(), Seat::default);
        for (seat, player) in self.seats.iter_mut().zip(&game.players) {
            seat.id = player.id;
            seat.public = public_fields(player);
            seat.drawn = player.drawn;
            seat.token = player.token;
            seat.hand.clear();
            if game.phase != Phase::Dealing {
                seat.hand.extend_from_slice(&player.hand);
            }
        }
    }

    fn seat(&self, id: Id) -> Option<&Seat> {
        self.seats.iter().find(|seat| seat.id == id)
    }

    fn me(&self, id: Id) -> Me<'_> {
        if let Some(seat) = self.seat(id) {
            return Me::Player(seat);
        }
        self.viewers.iter().find(|(viewer, _)| *viewer == id).map_or(Me::Nobody, |(_, role)| Me::Viewer(*role))
    }

    fn chaos_slot(&self, viewer: Option<Id>) -> usize {
        if viewer.is_some() && viewer == self.chooser { CHAOS_CHOOSER } else { CHAOS }
    }

    fn draw_slot(&self, viewer: Option<Id>) -> usize {
        if viewer.is_some() && viewer == self.drawer { DRAW_OWN } else { DRAW }
    }

    fn has_same_players(&self, other: &Self) -> bool {
        self.seats.iter().map(|seat| seat.id).eq(other.seats.iter().map(|seat| seat.id))
    }

    /// The complete state for one client.
    pub fn put_full(&self, e: &mut Enc, game: &Game, viewer: Id) {
        e.field("seq", &self.seq);
        if self.id > 0 {
            e.field("frameId", &self.id);
        }
        e.field("serverNow", &self.now);
        e.field("code", game.code.as_str());
        for slot in 0..CHAOS {
            self.slots.put_present(e, slot);
        }
        self.slots.put_present(e, self.chaos_slot(Some(viewer)));
        self.slots.put_present(e, self.draw_slot(Some(viewer)));
        self.put_players(e, Some(viewer));
        put_history(e, "actionLog", game.log.between(0, self.last_log));
        put_history(e, "presentationEvents", game.events.between(0, self.last_event));
        if self.me(viewer) != Me::Nobody {
            self.put_self(e, viewer);
        }
    }

    fn put_players(&self, e: &mut Enc, viewer: Option<Id>) {
        e.key("players");
        e.list(&self.seats, |e, seat| {
            e.map(|e| {
                e.field("id", &seat.id);
                for (key, value) in FIELDS.iter().zip(&seat.public) {
                    if *value != Field::Absent {
                        e.field(key, value);
                    }
                }
                if self.shown != Shown::Nothing && viewer != Some(seat.id) {
                    self.put_shown(e, "oppositeHand", &seat.hand);
                }
            });
        });
    }

    fn put_shown(&self, e: &mut Enc, key: &str, hand: &[Card]) {
        e.key(key);
        if self.shown == Shown::Faces {
            return e.list(hand, |e, card| {
                e.map(|e| {
                    e.field("trackingId", &card.id);
                    put_face(e, card.face, card.side());
                });
            });
        }
        e.items(|e| {
            for back in hand.iter().filter_map(|card| card.back) {
                e.item();
                e.map(|e| put_back(e, back));
            }
        });
    }

    fn put_self(&self, e: &mut Enc, viewer: Id) {
        e.key("self");
        match self.me(viewer) {
            Me::Player(seat) => e.map(|e| {
                e.field("id", &seat.id);
                e.field("role", &Role::Player);
                e.field("hand", seat.hand.as_slice());
                e.field("resumeToken", &seat.token);
                e.opt("drawnCardId", seat.drawn);
            }),
            Me::Viewer(role) => e.map(|e| {
                e.field("id", &viewer);
                e.field("role", &role);
                e.key("hand");
                e.list_header(0);
            }),
            Me::Nobody => e.nil(),
        }
    }

    /// Changes since `base` for one client, or with `None` for everybody who only watches.
    pub fn put_delta(&self, e: &mut Enc, base: &Self, game: &Game, viewer: Option<Id>) {
        self.put_common(e, base, game);
        self.put_personal(e, base, viewer);
    }

    fn put_common(&self, e: &mut Enc, base: &Self, game: &Game) {
        e.field("baseFrameId", &base.id);
        e.field("frameId", &self.id);
        e.field("seq", &self.seq);
        e.field("serverNow", &self.now);
        for slot in 0..CHAOS {
            if self.slots.get(slot) != base.slots.get(slot) {
                e.raw(self.slots.get(slot));
            }
        }
        if self.last_log != base.last_log {
            put_history(e, "actionLogAppend", game.log.between(base.last_log, self.last_log));
        }
        if self.last_event != base.last_event {
            put_history(e, "presentationEventsAppend", game.events.between(base.last_event, self.last_event));
        }
    }

    /// Whether `viewer` gets the same changes as somebody who only watches.
    pub fn is_ordinary(&self, base: &Self, viewer: Id) -> bool {
        let hides_own_hand = self.shown != Shown::Nothing && (self.shown != base.shown || !self.has_same_players(base));
        let acts = [self.chooser, base.chooser, self.drawer, base.drawer].contains(&Some(viewer));
        !acts && self.me(viewer) == base.me(viewer) && !(hides_own_hand && self.seat(viewer).is_some())
    }

    fn put_personal(&self, e: &mut Enc, base: &Self, viewer: Option<Id>) {
        if self.has_same_players(base) {
            e.attempt(|e| {
                e.key("playerPatches");
                let mut changed = false;
                e.items(|e| {
                    for (seat, before) in self.seats.iter().zip(&base.seats) {
                        changed |= self.put_player_patch(e, base, seat, before, viewer == Some(seat.id));
                    }
                });
                changed
            });
        } else {
            self.put_players(e, viewer);
        }

        for (now, before) in
            [(self.chaos_slot(viewer), base.chaos_slot(viewer)), (self.draw_slot(viewer), base.draw_slot(viewer))]
        {
            if self.slots.get(now) != base.slots.get(before) {
                e.raw(self.slots.get(now));
            }
        }

        let Some(viewer) = viewer else { return };
        match (self.me(viewer), base.me(viewer)) {
            (now, before) if now == before => {}
            (Me::Player(now), Me::Player(before)) if now.token == before.token => {
                let Some(patch) = Patch::between(&before.hand, &now.hand) else { return self.put_self(e, viewer) };
                e.key("selfHandPatch");
                e.map(|e| {
                    patch.put_removed(e, |e, card| card.id.put(e));
                    if !patch.added.is_empty() {
                        e.field("add", patch.added);
                    }
                    if now.drawn != before.drawn {
                        e.field("drawnCardId", &now.drawn);
                    }
                });
            }
            _ => self.put_self(e, viewer),
        }
    }

    fn put_player_patch(&self, e: &mut Enc, base: &Self, now: &Seat, before: &Seat, is_own: bool) -> bool {
        e.attempt(|e| {
            let mut changed = false;
            e.item();
            e.map(|e| {
                e.field("id", &now.id);
                for (key, (value, old)) in FIELDS.iter().zip(now.public.iter().zip(&before.public)) {
                    if value != old {
                        e.field(key, value);
                    }
                }
                if self.shown == Shown::Nothing && base.shown != Shown::Nothing {
                    e.key("oppositeHand");
                    e.nil();
                } else if self.shown != Shown::Nothing && !is_own {
                    self.put_shown_changes(e, base, now, before);
                }
                changed = e.fields() > 1;
            });
            changed
        })
    }

    fn put_shown_changes(&self, e: &mut Enc, base: &Self, now: &Seat, before: &Seat) {
        if self.shown != base.shown {
            return self.put_shown(e, "oppositeHand", &now.hand);
        }
        if now.hand == before.hand {
            return;
        }
        let Some(patch) = Patch::between(&before.hand, &now.hand) else {
            return self.put_shown(e, "oppositeHand", &now.hand);
        };
        e.key("oppositeHandPatch");
        e.map(|e| {
            patch.put_removed(e, |e, card| match card.back {
                Some(back) if self.shown == Shown::Backs => back_id(back).put(e),
                _ => card.id.put(e),
            });
            if !patch.added.is_empty() {
                self.put_shown(e, "add", patch.added);
            }
        });
    }
}

/// Turns one hand into another by taking cards out and adding new ones at the end.
struct Patch<'a> {
    before: &'a [Card],
    now: &'a [Card],
    added: &'a [Card],
}

impl<'a> Patch<'a> {
    /// Nothing if sending the whole hand is as short.
    fn between(before: &'a [Card], now: &'a [Card]) -> Option<Self> {
        let kept = before.iter().fold(0, |kept, card| kept + usize::from(now.get(kept) == Some(card)));
        let changes = before.len() - kept + now.len() - kept;
        (changes == 0 || changes < now.len()).then_some(Self { before, now, added: &now[kept..] })
    }

    fn put_removed(&self, e: &mut Enc, mut put_id: impl FnMut(&mut Enc, &Card)) {
        if self.before.len() == self.now.len() - self.added.len() {
            return;
        }
        e.key("remove");
        e.items(|e| {
            let mut kept = 0;
            for card in self.before {
                if self.now.get(kept) == Some(card) {
                    kept += 1;
                } else {
                    e.item();
                    put_id(e, card);
                }
            }
        });
    }
}

fn back_id(back: Back) -> CardText {
    base64url("back-", &back.tracking)
}

fn put_back(e: &mut Enc, back: Back) {
    e.field("trackingId", &back_id(back));
    put_face(e, back.hidden, Some(back.side.other()));
}

fn put_history<'a>(e: &mut Enc, key: &str, entries: impl ExactSizeIterator<Item = &'a [u8]>) {
    e.key(key);
    e.list_header(entries.len());
    for entry in entries {
        e.buf.extend_from_slice(entry);
    }
}

fn put_viewers(e: &mut Enc, game: &Game) {
    let starter = game.waiting_starter();
    let mut viewers: Vec<_> = game.viewers.iter().collect();
    if viewers.len() > 1 {
        viewers.sort_by(|a, b| compare_names(&a.nickname, &b.nickname));
    }
    e.list(&viewers, |e, viewer| {
        e.map(|e| {
            e.field("id", &viewer.id);
            e.field("nickname", &*viewer.nickname);
            e.field("avatarId", &viewer.avatar);
            e.field("connected", &viewer.connected);
            e.field("role", &viewer.role);
            if starter == Some(viewer.id) {
                e.field("canStartNextRound", &true);
            }
        });
    });
}

const DICT_SYMBOLS: &[u8] = b" _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$";

const ASCII_RANK: [u16; 128] = {
    let mut table = [0u16; 128];
    let mut byte = 0usize;
    while byte < 128 {
        let b = byte as u8;
        let mut sym = 0usize;
        let mut found = false;
        while sym < DICT_SYMBOLS.len() {
            if DICT_SYMBOLS[sym] == b {
                table[byte] = sym as u16;
                found = true;
                break;
            }
            sym += 1;
        }
        if !found {
            let lower = if b >= b'A' && b <= b'Z' { b + 32 } else { b };
            let group = if lower.is_ascii_alphanumeric() { 2u16 } else { 1u16 };
            table[byte] = (group << 8) | (lower as u16);
        }
        byte += 1;
    }
    table
};

/// The order of a dictionary: symbols before digits before letters, then accents, then small letters before capitals.
fn compare_names(a: &str, b: &str) -> Ordering {
    // Fast path: pure ASCII names compare in place via an O(1) rank table with zero heap allocations.
    if a.is_ascii() && b.is_ascii() {
        let mut capital_tie = Ordering::Equal;
        for (&ab, &bb) in a.as_bytes().iter().zip(b.as_bytes()) {
            let ord = ASCII_RANK[usize::from(ab)].cmp(&ASCII_RANK[usize::from(bb)]);
            if ord != Ordering::Equal {
                return ord;
            }
            if capital_tie == Ordering::Equal {
                capital_tie = ab.is_ascii_uppercase().cmp(&bb.is_ascii_uppercase());
            }
        }
        return a.len().cmp(&b.len()).then(capital_tie);
    }

    compare_names_unicode(a, b)
}

fn compare_names_unicode(a: &str, b: &str) -> Ordering {
    let rank = |letter: char| match DICT_SYMBOLS.iter().position(|&s| char::from(s) == letter) {
        Some(index) => (0u8, index as u32),
        None => (1 + u8::from(letter.is_alphanumeric()), letter as u32),
    };
    // Unicode does not take these apart, but dictionaries do.
    let plain = |letter: char| match letter {
        'ø' => "o",
        'ł' => "l",
        'đ' | 'ð' => "d",
        'ħ' => "h",
        'æ' => "ae",
        'œ' => "oe",
        'ß' => "ss",
        _ => "",
    };
    let letters = |text: &str| -> Vec<(u8, u32)> {
        let base = text.nfd().filter(|letter| !is_combining_mark(*letter)).flat_map(char::to_lowercase);
        base.flat_map(|letter| plain(letter).is_empty().then_some(letter).into_iter().chain(plain(letter).chars()))
            .map(rank)
            .collect()
    };
    let accents = |text: &str| -> Vec<char> {
        let small = text.nfd().flat_map(char::to_lowercase);
        small.filter(|letter| is_combining_mark(*letter) || !plain(*letter).is_empty()).collect()
    };
    let capitals = |text: &str| -> Vec<bool> { text.chars().map(char::is_uppercase).collect() };
    letters(a).cmp(&letters(b)).then_with(|| accents(a).cmp(&accents(b))).then_with(|| capitals(a).cmp(&capitals(b)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_sort_like_in_a_dictionary() {
        let sorted =
            " _-,;:!?.'\"()[]{}@*/\\&#%`^+<=>|~$0123456789aAbBcCdDeEfFgGhHiIjJkKlLmMnNoOpPqQrRsStTuUvVwWxXyYzZ";
        let names: Vec<String> = sorted.chars().map(String::from).collect();
        assert!(names.is_sorted_by(|a, b| compare_names(a, b).is_lt()));
        for (a, b) in [
            ("a b", "ab"),
            ("ab", "aB"),
            ("aB", "Ab"),
            ("apa", "Zeta"),
            ("e", "é"),
            ("é", "f"),
            ("résumé", "resume2"),
            ("😀", "x"),
            ("Øyvind", "Zed"),
            ("Łukasz", "Zoe"),
            ("æon", "zed"),
            ("Straße", "Strast"),
            ("o", "ø"),
        ] {
            assert!(compare_names(a, b).is_lt(), "{a} {b}");
        }
    }

    #[test]
    fn ascii_fast_path_matches_unicode_reference_exhaustively() {
        // Exhaustive check across all 128 x 128 single-byte ASCII pairs.
        for a in 0u8..128 {
            let sa = [a];
            let sa = std::str::from_utf8(&sa).unwrap();
            for b in 0u8..128 {
                let sb = [b];
                let sb = std::str::from_utf8(&sb).unwrap();
                assert_eq!(compare_names(sa, sb), compare_names_unicode(sa, sb), "pair ({a:?}, {b:?})");
            }
        }

        // Deterministic multi-character property test across mixed lengths, symbols, digits, and casing.
        let alphabet = b" _-!@#019aAbBzZ[]~";
        let mut seed = 0x9e37_79b9_7f4a_7c15u64;
        let mut next = || {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed
        };
        let samples: Vec<String> = (0..120)
            .map(|_| {
                let len = (next() % 7) as usize;
                (0..len).map(|_| alphabet[(next() as usize) % alphabet.len()] as char).collect()
            })
            .collect();
        for a in &samples {
            assert_eq!(compare_names(a, a), Ordering::Equal);
            for b in &samples {
                let fast = compare_names(a, b);
                let reference = compare_names_unicode(a, b);
                assert_eq!(fast, reference, "mismatch for ({a:?}, {b:?})");
                assert_eq!(fast, compare_names(b, a).reverse(), "antisymmetry for ({a:?}, {b:?})");
            }
        }
    }
}
