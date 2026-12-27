//! The rules, tested with hands and moves written as text.
//!
//! `r7` is a red seven, `bdraw2` a blue Draw Two and `wild4` a Wild Draw Four. `r7/k3` is a Flip card
//! with a pink three on its back. The players are called a, b, c and so on, and `a` hosts.
//! After every move the table checks what each client sees, see `clients`.

mod absent;
mod chaos;
mod clients;
mod dealing;
mod deflect;
mod flip;
mod lobby;
mod one;
mod penalties;
mod random;
mod standard;
mod swaps;
mod teams;

use super::*;
use crate::actions::perform;
use crate::settings::Input;
use crate::wire::Value;
use clients::Clients;
use std::cell::Cell;
use std::ops::{Deref, DerefMut};

const START: i64 = 1_800_000_000_000;
const IDS: [&str; 10] = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"];
const NAMES: [&str; 10] = ["Ava", "Ben", "Cy", "Dee", "Eve", "Flo", "Gus", "Hal", "Ida", "Jo"];

// ----- Cards as text -----

fn face(text: &str) -> Face {
    if let Some(special) = Special::parse(text) {
        return Face { color: None, value: Val::Is(special) };
    }
    let (color, value) = text.split_at(1);
    let color = match color {
        "k" => Color::Pink,
        first => *Color::ALL.iter().find(|color| color.name().starts_with(first)).unwrap(),
    };
    let value = value.parse().map(Val::Num).ok().or_else(|| Special::parse(value).map(Val::Is));
    Face { color: Some(color), value: value.unwrap_or_else(|| panic!("there is no card {text}")) }
}

fn card(text: &str) -> Card {
    thread_local!(static SERIAL: Cell<u16> = const { Cell::new(0) });
    let serial = SERIAL.get();
    SERIAL.set(serial + 1);
    let (front, back) = text.split_once('/').map_or((text, None), |(front, back)| (front, Some(back)));
    let front = face(front);
    let mut tracking = [0; 12];
    tracking[..2].copy_from_slice(&serial.to_be_bytes());
    Card {
        id: CardId { fresh: 0, origin: Origin::ExtraSpecial { serial, value: front.value } },
        deck: 0,
        face: front,
        back: back.map(|back| Back { side: Side::Light, hidden: face(back), tracking }),
    }
}

fn cards(text: &str) -> Vec<Card> {
    text.split_whitespace().map(card).collect()
}

fn name(card: &Card) -> String {
    let color = match card.color() {
        None => "",
        Some(Color::Pink) => "k",
        Some(color) => &color.name()[..1],
    };
    format!("{color}{}", card.value().name())
}

fn names(cards: &[Card]) -> String {
    cards.iter().map(name).collect::<Vec<_>>().join(" ")
}

// ----- Settings as text -----

/// `mode=flip stacking -call` is a Flip game with stacking and without One calls.
fn settings(text: &str) -> Input {
    let mut input = Input::default();
    for word in text.split_whitespace() {
        let (key, value) = word.trim_start_matches('-').split_once('=').unwrap_or((word.trim_start_matches('-'), ""));
        let on = Some(!word.starts_with('-'));
        let number = value.parse().ok();
        match key {
            "mode" => input.mode = Some(Mode::parse(value).unwrap()),
            "absent" => input.absent = Some(Absent::parse(value).unwrap()),
            "target" => {
                input.target = Some(match value {
                    "lastStand" => Target::LastStand,
                    "500" => Target::Points,
                    _ => Target::Rounds,
                });
            }
            "specials" => {
                let mode = ("chaosSpecialSpawnMode".into(), Value::Str("percentage".into()));
                let percent = ("chaosSpecialSpawnPercent".into(), Value::Num(value.parse().unwrap()));
                input.mode_options = Some(Value::Map(vec![mode, percent]));
            }
            "max" => input.max_players = number,
            "time" => input.turn_timeout = number,
            "boxes" => input.deck_boxes = number,
            "join" => input.mid_game_join = on,
            "jump" => input.jump_in = on,
            "stacking" => input.stacking = on,
            "deflect" => input.deflect = on,
            "teams" => input.teams = on,
            "challenge" => input.challenge = on,
            "call" => input.call = on,
            "batch" => input.batch = on,
            "shortcuts" => input.shortcuts = on,
            "autocall" => input.auto_call = on,
            _ => panic!("there is no setting {key}"),
        }
    }
    input
}

// ----- What clients see -----

fn text_of(value: &Value) -> String {
    match value {
        Value::Undefined => "-".to_owned(),
        Value::Nil => "nil".to_owned(),
        Value::Bool(value) => value.to_string(),
        Value::Num(number) => number.to_string(),
        Value::Str(text) => text.clone(),
        Value::List(items) => items.iter().map(text_of).collect::<Vec<_>>().join(","),
        _ => "{}".to_owned(),
    }
}

fn at<'a>(value: &'a Value, path: &str) -> &'a Value {
    path.split('.').fold(value, |value, step| match value {
        Value::List(items) => items.get(step.parse::<usize>().unwrap()).unwrap_or(&Value::Undefined),
        value => value.get(step).unwrap_or(&Value::Undefined),
    })
}

/// Compares some fields: `kind=draw2 targetPlayerId=b winner=-`, where `-` is a field that is missing.
#[track_caller]
fn expect(value: &Value, fields: &str) {
    for field in fields.split_whitespace() {
        let (path, wanted) = field.split_once('=').unwrap();
        assert_eq!(text_of(at(value, path)), wanted, "{path}");
    }
}

#[track_caller]
fn must<T>(result: Res<T>) -> T {
    result.unwrap_or_else(|error| panic!("{}: {}", error.code, error.message))
}

// ----- A table -----

struct Table {
    game: Game,
    clients: Clients,
}

impl Deref for Table {
    type Target = Game;
    fn deref(&self) -> &Game {
        &self.game
    }
}

impl DerefMut for Table {
    fn deref_mut(&mut self) -> &mut Game {
        &mut self.game
    }
}

/// The same cards are shuffled in every run.
fn lobby(players: usize, rules: &str) -> Table {
    crate::rng::seed(1);
    room(players, settings(rules), false)
}

fn room(players: usize, input: Input, randomizes_flip_pairs: bool) -> Table {
    let mut game = Game::new("TABLE2".to_owned(), Settings::merge(input), randomizes_flip_pairs);
    game.now = START;
    let mut table = Table { game, clients: Clients::default() };
    for id in &IDS[..players] {
        table.join(id);
    }
    table
}

/// A round that is running: one hand per player, red five on the pile, `a` to act and only yellow nines to draw.
fn table(hands: &str, rules: &str) -> Table {
    let mut table = lobby(hands.split('|').count(), rules);
    for (player, hand) in table.players.iter_mut().zip(hands.split('|')) {
        player.hand = cards(hand);
    }
    table.phase = Phase::Playing;
    table.round = 1;
    table.active_color = Some(Color::Red);
    table.discard = cards("r5");
    table.draw_pile = cards(&"y9 ".repeat(60));
    table.turn_deadline = Some(START + 30_000);
    if table.settings.mode == Mode::Flip {
        table.flip_side = Some(Side::Light);
        table.add_backs();
    }
    table.sync();
    table
}

impl Table {
    fn sync(&mut self) {
        self.clients.sync(&mut self.game);
    }

    /// Flip cards whose back does not matter show the same on both sides.
    fn add_backs(&mut self) {
        let Some(side) = self.flip_side else { return };
        let Game { players, draw_pile, discard, .. } = &mut self.game;
        let hands = players.iter_mut().flat_map(|player| &mut player.hand);
        for card in hands.chain(draw_pile).chain(discard).filter(|card| card.back.is_none()) {
            let Origin::ExtraSpecial { serial, .. } = card.id.origin else { continue };
            let mut tracking = [0; 12];
            tracking[..2].copy_from_slice(&serial.to_be_bytes());
            card.back = Some(Back { side, hidden: card.face, tracking });
        }
    }

    fn join(&mut self, id: &str) -> Role {
        let nickname = IDS.iter().position(|item| *item == id).map_or(id, |index| NAMES[index]);
        let role = must(self.add_player(Id::new(id), nickname.into(), Avatar::Sun, None));
        self.sync();
        role
    }

    /// The same person with a new session.
    fn resume(&mut self, id: &str, new: &str) {
        let player = self.player(id);
        let (nickname, token) = (player.nickname.clone(), player.token);
        must(self.add_player(Id::new(new), nickname, Avatar::Sun, Some(token.as_str())));
        self.sync();
    }

    // ----- Moves -----

    /// Moves that the rules allow, separated by `;`.
    #[track_caller]
    fn ok(&mut self, moves: &str) {
        for line in moves.split(';') {
            if let Err(error) = self.act(line) {
                panic!("{line}: {} ({})", error.code, error.message);
            }
            self.sync();
        }
    }

    /// A move that is refused with this code or message, and that changes nothing.
    #[track_caller]
    fn no(&mut self, line: &str, why: &str) {
        let state = |game: &Game| {
            let hands: Vec<String> = game.players.iter().map(|player| names(&player.hand)).collect();
            (hands, game.draw_pile.len(), game.discard.len(), game.current_seat, game.clockwise, game.phase)
        };
        let before = state(self);
        match self.act(line) {
            Ok(()) => panic!("{line} was allowed"),
            Err(error) => assert!(
                error.code == why || error.message.contains(why),
                "{line}: {} ({}) instead of {why}",
                error.code,
                error.message
            ),
        }
        assert!(state(self) == before, "{line} was refused but changed the table");
        self.sync();
    }

    fn act(&mut self, line: &str) -> Res {
        let words: Vec<&str> = line.split_whitespace().collect();
        let (who, verb, rest) = (Id::new(words[0]), words[1], &words[2..]);
        let first = rest.first().copied().unwrap_or("");
        let color = rest.last().copied().filter(|word| Color::parse(word).is_some());
        let word = |text: &str| Value::Str(text.to_owned());
        let person = |key| vec![(key, word(first))];
        let truth = |key, value| vec![(key, Value::Bool(value))];
        let (kind, mut body) = match verb {
            "drops" => return self.set_connected(who, false),
            "reconnects" => return self.set_connected(who, true),
            "sets" => return self.update_settings(who, settings(&rest.join(" "))),
            "plays" if first == "drawn" => ("game.playDrawn", truth("play", true)),
            "keeps" => ("game.playDrawn", truth("play", false)),
            "plays" => ("game.playCard", vec![("cardId", self.held(who, &[first]).remove(0))]),
            "batches" => {
                let count = rest.len() - usize::from(color.is_some());
                ("game.playBatch", vec![("cardIds", Value::List(self.held(who, &rest[..count])))])
            }
            "draws" => ("game.drawCard", vec![]),
            "calls" => ("game.callOne", vec![]),
            "catches" => ("game.catchOne", person("targetId")),
            "challenges" => ("game.challenge", truth("accept", true)),
            "declines" => ("game.challenge", truth("accept", false)),
            "targets" => ("game.chooseChaosTarget", person("targetId")),
            "takes" => {
                let target = self.chaos.as_ref().and_then(|chaos| chaos.target).unwrap_or_default();
                ("game.chooseChaosCard", vec![("cardId", self.held(target, &[first]).remove(0))])
            }
            "swaps" => ("game.chooseSwapTarget", person("targetId")),
            "hunts" if first.is_empty() => ("game.drawColorCard", vec![]),
            "hunts" => ("game.chooseColorDraw", person("mode")),
            "leaves" => ("room.setAway", truth("away", true)),
            "returns" => ("room.setAway", truth("away", false)),
            "kicks" => ("room.kick", person("playerId")),
            "adds" => ("room.addBot", vec![]),
            "joins" => ("room.setTeam", vec![("team", Value::Num(first.parse().unwrap()))]),
            "readies" => ("room.ready", vec![]),
            "starts" => ("game.start", vec![]),
            "shuffles" => ("game.reshuffleDeck", vec![]),
            "begins" => ("game.beginDeal", vec![]),
            "deals" if first.is_empty() => ("game.autoDeal", vec![]),
            "deals" => ("game.dealCard", person("targetPlayerId")),
            _ => panic!("there is no move {verb}"),
        };
        body.extend(color.map(|color| ("declaredColor", word(color))));
        let body = Value::Map(body.into_iter().map(|(key, value)| (key.into(), value)).collect());
        perform(&mut self.game, who, kind, &body).expect("a message the server knows")
    }

    /// The ids of these cards in a hand; `#2` is the third card. A card that is not there gets an id
    /// that does not exist.
    fn held(&self, who: Id, wanted: &[&str]) -> Vec<Value> {
        let hand = self.find(who).map_or(&[][..], |index| &self.players[index].hand);
        let mut used: Vec<CardId> = Vec::new();
        let mut id = |wanted: &str| {
            if let Some(index) = wanted.strip_prefix('#') {
                return hand.get(index.parse::<usize>().unwrap()).map(|card| card.id.text().to_string());
            }
            let card = hand.iter().find(|card| name(card) == wanted && !used.contains(&card.id))?;
            used.push(card.id);
            Some(card.id.text().to_string())
        };
        wanted.iter().map(|wanted| Value::Str(id(wanted).unwrap_or_else(|| format!("no {wanted}")))).collect()
    }

    // ----- Time -----

    /// Lets time pass and does what is due by then, once.
    fn wait(&mut self, ms: i64) -> bool {
        self.now += ms;
        let changed = must(self.tick());
        self.sync();
        changed
    }

    /// Jumps to the next thing that happens by itself.
    #[track_caller]
    fn step(&mut self) {
        let wake = self.next_wake().expect("something is due");
        self.wait((wake - self.now).max(0));
    }

    /// Lets draws, batches, flips and effects run to their end while nobody acts.
    #[track_caller]
    fn settle(&mut self) {
        for _ in 0..500 {
            if !self.is_busy() {
                return;
            }
            self.step();
        }
        panic!("the table never comes to rest");
    }

    /// The delay before an automatic move, the move, and what it causes.
    fn automate(&mut self) {
        self.wait(0);
        self.wait(1_400);
        self.settle();
    }

    #[track_caller]
    fn deal_out(&mut self) {
        for _ in 0..500 {
            if self.phase != Phase::Dealing {
                return;
            }
            self.step();
        }
        panic!("the deal never ends");
    }

    /// Waits until One can be called.
    #[track_caller]
    fn open_window(&mut self) {
        self.now = self.one_window.as_ref().expect("a One window").opens;
    }

    /// Lets the One window close without a call.
    #[track_caller]
    fn miss_window(&mut self) {
        let deadline = self.one_window.as_ref().expect("a One window").deadline;
        self.wait(deadline + 1 - self.now);
        assert!(self.one_window.is_none());
    }

    // ----- Looking at the table -----

    #[track_caller]
    fn player(&self, id: &str) -> &Player {
        let index = self.find(Id::new(id));
        &self.players[index.unwrap_or_else(|| panic!("{id} is not seated"))]
    }

    #[track_caller]
    fn hand(&self, id: &str) -> String {
        names(&self.player(id).hand)
    }

    fn counts(&self) -> Vec<usize> {
        self.players.iter().map(|player| player.hand.len()).collect()
    }

    fn scores(&self) -> Vec<u32> {
        self.players.iter().map(|player| player.score).collect()
    }

    fn ranks(&self) -> Vec<u32> {
        self.players.iter().map(|player| player.rank).collect()
    }

    fn seated(&self) -> String {
        self.players.iter().map(|player| player.id.to_string()).collect::<Vec<_>>().join(" ")
    }

    fn hosts(&self) -> String {
        let hosts = self.players.iter().filter(|player| player.is_host);
        hosts.map(|player| player.id.to_string()).collect::<Vec<_>>().join(" ")
    }

    fn turn(&mut self) -> String {
        self.current_id().map_or("-".to_owned(), |id| id.to_string())
    }

    fn window(&self) -> String {
        self.one_window.as_ref().map_or("-".to_owned(), |window| window.player.to_string())
    }

    fn winner(&self) -> String {
        self.round_winner.map_or("-".to_owned(), |id| id.to_string())
    }

    fn pile_top(&self) -> String {
        names(&self.discard[self.discard.len() - 1..])
    }

    /// The first card is drawn first.
    fn pile(&mut self, text: &str) {
        self.draw_pile = cards(text);
        self.draw_pile.reverse();
        self.add_backs();
    }

    fn put_on_top(&mut self, text: &str) {
        self.discard.push(card(text));
    }

    fn view(&mut self, who: &str) -> Value {
        self.sync();
        self.clients.view(Id::new(who)).clone()
    }

    /// What `who` sees, for example `pendingStack: kind=draw2 totalDraw=4`, or `pendingStack: -` for nothing.
    #[track_caller]
    fn sees(&mut self, who: &str, wanted: &str) {
        let view = self.view(who);
        let (path, fields) = wanted.split_once(": ").unwrap();
        match fields {
            "-" => assert_eq!(at(&view, path), &Value::Undefined, "{path}"),
            fields => expect(at(&view, path), fields),
        }
    }

    /// What everybody sees.
    #[track_caller]
    fn shows(&mut self, wanted: &str) {
        self.sees("", wanted);
    }

    /// How long something lasts, from its own times.
    #[track_caller]
    fn lasts(&mut self, path: &str) -> f64 {
        let view = self.view("");
        let time = |key| at(at(&view, path), key).as_num().unwrap_or_else(|| panic!("{path} has no {key}"));
        time("resolvesAt") - time("startsAt")
    }

    fn all_events(&self) -> Vec<Value> {
        self.events.between(0, u32::MAX).map(clients::read).collect()
    }

    /// The newest animation of a kind.
    fn event(&self, kind: &str) -> Value {
        let mut events = self.all_events();
        events.retain(|event| text_of(at(event, "kind")) == kind);
        events.pop().unwrap_or(Value::Undefined)
    }

    fn has_logged(&self, message: &str) -> bool {
        self.log.between(0, u32::MAX).any(|entry| text_of(at(&clients::read(entry), "message")).contains(message))
    }
}
