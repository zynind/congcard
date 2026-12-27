//! Whole rounds with random rules, played by people who also leave, return and send nonsense.
//!
//! `SIM_ROUNDS` sets how many rounds are played and `SIM_SEED` which ones. A failure names its round,
//! and `SIM_ROUND` with the same seed plays only that one again.

use super::*;
use crate::rng::{self, pick, unit};
use std::collections::HashSet;
use std::panic::{AssertUnwindSafe, catch_unwind};

const STEP_LIMIT: usize = 20_000;
/// Absences make a round very long, so everybody comes back after this many steps.
const TROUBLE_STEPS: usize = 150;
/// With fewer cards than this, random players trade the same few cards for thousands of turns.
const SHORT_PILE_PER_PLAYER: usize = 6;
const WORKERS: usize = 4;

fn chance(probability: f64) -> bool {
    unit() < probability
}

struct Round {
    t: Table,
    /// How many cards there are, wherever they are.
    size: usize,
    /// The newest log entry that has been read.
    log_seq: u32,
    steps: usize,
    sessions: usize,
    has_trouble: bool,
    moves: Vec<String>,
}

fn random_input(mode: Mode, players: usize) -> Input {
    let flag = |probability| Some(chance(probability));
    let target = pick(&[Target::Rounds, Target::Points, Target::LastStand]);
    let allows_teams = players == 4 && mode != Mode::Chaos && target != Target::LastStand;
    Input {
        mode: Some(mode),
        target: Some(target),
        max_players: Some(6),
        turn_timeout: Some(15),
        teams: Some(allows_teams && chance(0.6)),
        stacking: flag(0.5),
        deflect: flag(0.5),
        jump_in: flag(0.4),
        batch: flag(0.5),
        challenge: flag(0.75),
        call: flag(0.6),
        absent: Some(pick(Absent::ALL)),
        auto_call: flag(0.5),
        ..Input::default()
    }
}

impl Round {
    fn new(index: usize) -> Self {
        let players = 2 + index / Mode::ALL.len() % 5;
        let input = random_input(Mode::ALL[index % Mode::ALL.len()], players);
        let mut t = room(players, input, chance(0.5));
        t.clients.samples = true;
        for index in 0..players {
            t.players[index].ping = (unit() * 300.0) as i64;
            t.players[index].ready = true;
        }
        let has_trouble = chance(0.35);
        Self { t, size: 0, log_seq: 0, steps: 0, sessions: 0, has_trouble, moves: Vec::new() }
    }

    fn play(&mut self) {
        self.perform("a starts".to_owned());
        self.size = self.cards().len();
        self.log_seq = self.t.seq;
        let mut shortens_pile = chance(0.2);
        while matches!(self.t.phase, Phase::Dealing | Phase::Playing) {
            self.steps += 1;
            assert!(self.steps <= STEP_LIMIT, "the round never ends");
            if shortens_pile && self.t.phase == Phase::Playing {
                // The discards are soon shuffled, and later a fresh box is needed.
                shortens_pile = false;
                let rest = SHORT_PILE_PER_PLAYER * self.t.players.len();
                self.size -= self.t.draw_pile.len().saturating_sub(rest);
                self.t.draw_pile.truncate(rest);
            }
            self.step();
            self.t.sync();
            self.check();
        }
        self.check_result();
    }

    fn perform(&mut self, line: String) {
        let result = self.t.act(&line);
        self.moves.push(line);
        must(result);
    }

    fn step(&mut self) {
        if self.has_trouble && self.steps < TROUBLE_STEPS && chance(0.05) {
            return self.disturb();
        }
        if self.steps == TROUBLE_STEPS {
            for index in 0..self.t.players.len() {
                self.bring_back(index);
            }
            return;
        }
        let nobody_deals = self.t.phase == Phase::Dealing && !self.t.players.iter().any(Player::is_available);
        if self.t.paused || nobody_deals {
            let absent = |index: &usize| !self.t.players[*index].is_available() && self.t.players[*index].rank == 0;
            let absent: Vec<usize> = (0..self.t.players.len()).filter(absent).collect();
            self.t.now += (unit() * 20_000.0) as i64;
            return self.bring_back(pick(&absent));
        }

        let wake = self.t.next_wake();
        if let Some(opens) = self.t.one_window.as_ref().map(|window| window.opens)
            && opens > self.t.now
            && wake.is_none_or(|wake| opens < wake)
        {
            self.t.now = opens;
        }
        let thinks_until = self.t.now + (unit() * 1_200.0) as i64;
        if chance(0.9) && wake.is_none_or(|wake| thinks_until < wake) {
            let moves = self.legal_moves();
            if !moves.is_empty() {
                self.t.now = thinks_until;
                // A window may have closed in the meantime.
                if let Some(line) = random_item(self.legal_moves()) {
                    return self.perform(line);
                }
            }
        }
        if chance(0.02) {
            return self.send_nonsense();
        }
        match wake {
            Some(wake) => {
                self.moves.push("tick".to_owned());
                self.t.now = wake.max(self.t.now + 10);
                must(self.t.tick());
            }
            None => {
                let line = random_item(self.legal_moves()).expect("somebody can act");
                self.perform(line);
            }
        }
    }

    // ----- What the rules allow -----

    /// Every one of these moves must be accepted.
    fn legal_moves(&self) -> Vec<String> {
        let t = &self.t;
        if t.phase == Phase::Dealing {
            return self.dealer_moves();
        }
        let is_present = |id: Id| t.find(id).is_some_and(|index| t.players[index].is_available());
        let mut moves = Vec::new();
        if let Some(draw) = &t.draw {
            let is_free = draw.reveal.is_none() && draw.settles.is_none();
            if draw.reason == Reason::ColorHunt && is_present(draw.player) && is_free {
                match draw.mode {
                    DrawMode::Choice => {
                        moves.extend(["manual", "auto"].map(|mode| format!("{} hunts {mode}", draw.player)))
                    }
                    DrawMode::Manual => moves.push(format!("{} hunts", draw.player)),
                    DrawMode::Auto => {}
                }
            }
            return moves;
        }
        if t.batch.is_some() || t.flipping.is_some() {
            return moves;
        }
        if let Some(swap) = &t.swap {
            if !swap.moving && is_present(swap.actor) {
                moves.extend(swap.eligible.iter().flatten().map(|id| format!("{} swaps {id}", swap.actor)));
            }
            return moves;
        }
        if let Some(chaos) = t.chaos.as_ref().filter(|chaos| !chaos.is_nuke_countdown()) {
            if let Some(chooser) = chaos.chooser.filter(|id| is_present(*id)) {
                match chaos.phase {
                    ChaosPhase::ChooseTarget => {
                        moves.extend(chaos.eligible.iter().flatten().map(|id| format!("{chooser} targets {id}")));
                    }
                    ChaosPhase::ChooseCard => {
                        let target = &t.players[t.find(chaos.target.unwrap()).unwrap()];
                        moves.extend((0..target.hand.len()).map(|index| format!("{chooser} takes #{index}")));
                    }
                    _ => {}
                }
            }
            return moves;
        }

        if t.one_call.is_some() || t.one_catch.is_some() {
            return moves;
        }
        if let Some(window) = t.one_window.as_ref().filter(|window| t.now <= window.deadline) {
            if t.now >= window.opens {
                let owner = &t.players[t.find(window.player).unwrap()];
                if owner.is_available() {
                    moves.push(format!("{} calls", owner.id));
                }
                let is_partner = |player: &Player| t.settings.teams && player.team == owner.team;
                let catches = |player: &&Player| player.is_available() && player.id != owner.id && !is_partner(player);
                if chance(0.3) {
                    let catchers = t.players.iter().filter(catches);
                    moves.extend(catchers.map(|player| format!("{} catches {}", player.id, owner.id)));
                }
            }
            return moves;
        }

        if let Some(challenge) = t.challenge.as_ref().filter(|challenge| is_present(challenge.challenger)) {
            moves.extend(["challenges", "declines"].map(|verb| format!("{} {verb}", challenge.challenger)));
        }
        let current = t.players.iter().find(|player| player.seat == t.current_seat).unwrap();
        if current.is_available() {
            self.add_turn_moves(current, &mut moves);
        }
        if t.settings.jump_in && t.challenge.is_none() && chance(0.5) {
            self.add_jump_ins(current, &mut moves);
        }
        moves
    }

    fn dealer_moves(&self) -> Vec<String> {
        let deal = self.t.deal.as_ref().unwrap();
        let Some(dealer) = deal.dealer.filter(|id| self.t.players[self.t.find(*id).unwrap()].is_available()) else {
            return Vec::new();
        };
        if deal.event.is_some() {
            return Vec::new();
        }
        match deal.stage {
            Stage::ShuffleChoice => ["shuffles", "begins"].map(|verb| format!("{dealer} {verb}")).to_vec(),
            Stage::Manual => {
                let short = self.t.players.iter().filter(|player| player.hand.len() < deal.hand_size);
                let deals = short.map(|player| format!("{dealer} deals {}", player.id));
                deals.chain([format!("{dealer} deals")]).collect()
            }
            _ => Vec::new(),
        }
    }

    fn add_turn_moves(&self, player: &Player, moves: &mut Vec<String>) {
        let t = &self.t;
        let id = player.id;
        for (index, card) in player.hand.iter().enumerate().filter(|(_, card)| self.is_playable(player, card)) {
            let color = self.color_for(player, card);
            // Somebody who keeps drawing never gets rid of their cards.
            let line = if player.drawn.is_some() && chance(0.5) {
                format!("{id} plays drawn{color}")
            } else {
                format!("{id} plays #{index}{color}")
            };
            moves.extend(std::iter::repeat_n(line, 10));

            let deflects = t.stack.is_some() && matches!(card.value(), SKIP | REVERSE);
            let is_challenged = t.challenge.is_some() && t.stack.is_none();
            if t.settings.batch && card.value().is_batchable() && !deflects && !is_challenged {
                let is_equal = |other: &usize| *other != index && player.hand[*other].value() == card.value();
                let same: Vec<usize> = (0..player.hand.len()).filter(is_equal).collect();
                if !same.is_empty() {
                    let count = 1 + (unit() * same.len() as f64) as usize;
                    let more: String = same[..count].iter().map(|index| format!(" #{index}")).collect();
                    moves.extend(std::iter::repeat_n(format!("{id} batches #{index}{more}{color}"), 4));
                }
            }
        }
        if player.drawn.is_some() {
            moves.push(format!("{id} keeps"));
        } else if t.challenge.is_none() {
            moves.push(format!("{id} draws"));
        }
    }

    fn add_jump_ins(&self, current: &Player, moves: &mut Vec<String>) {
        let t = &self.t;
        let top = t.discard.last().unwrap();
        if t.stack.is_some() && !(t.settings.stacking && top.value().stack_amount().is_some()) {
            return;
        }
        for player in t.players.iter().filter(|player| player.is_available() && player.id != current.id) {
            let hits_winner = t.stack.as_ref().is_some_and(|stack| self.next_to(player, true) == stack.winner);
            let same = player.hand.iter().position(|card| card.face == top.face && !self.is_nuke_blocked(card));
            if let Some(index) = same.filter(|_| player.drawn.is_none() && !hits_winner) {
                moves.push(format!("{} plays #{index}{}", player.id, self.color_for(player, &player.hand[index])));
            }
        }
    }

    /// Whoever sits next in, or against, the direction of play. Finished players do not count.
    fn next_to(&self, player: &Player, with_direction: bool) -> Option<Id> {
        let seated: Vec<Id> = self.t.players.iter().filter(|player| player.rank == 0).map(|player| player.id).collect();
        let index = seated.iter().position(|id| *id == player.id)?;
        let step = if with_direction == self.t.clockwise { 1 } else { seated.len() - 1 };
        Some(seated[(index + step) % seated.len()])
    }

    /// The written rules, read a second time instead of asking the engine.
    fn is_playable(&self, player: &Player, card: &Card) -> bool {
        let t = &self.t;
        if player.drawn.is_some_and(|drawn| drawn != card.id) || self.is_nuke_blocked(card) {
            return false;
        }
        if let Some(stack) = &t.stack {
            let reaches = |with_direction| {
                let receiver = self.next_to(player, with_direction);
                (receiver != Some(player.id) && receiver != stack.winner).then_some(())
            };
            let stacks =
                t.settings.stacking && card.value() == stack.kind && self.next_to(player, true) != stack.winner;
            let has_color = t.settings.deflect && card.color().is_some() && card.color() == t.active_color;
            return stacks
                || has_color && card.value() == SKIP && reaches(true).is_some()
                || has_color && card.value() == REVERSE && reaches(false).is_some();
        }
        let top = t.discard.last().unwrap();
        t.challenge.is_none()
            && (card.color().is_none()
                || t.active_color.is_none()
                || card.color() == t.active_color
                || card.value() == top.value())
    }

    fn is_nuke_blocked(&self, card: &Card) -> bool {
        let counts_down = self.t.chaos.as_ref().is_some_and(Chaos::is_nuke_countdown);
        counts_down && (card.color().is_none() || card.value() == THROWUP)
    }

    /// The color to declare with a card, if it needs one.
    fn color_for(&self, player: &Player, card: &Card) -> String {
        if !card.value().needs_color() {
            return String::new();
        }
        let colors = if self.t.flip_side == Some(Side::Dark) { Color::DARK } else { Color::LIGHT };
        format!(" {}", pick(&player.hand).color().unwrap_or_else(|| pick(&colors)).name())
    }

    // ----- Trouble -----

    fn disturb(&mut self) {
        let index = (unit() * self.t.players.len() as f64) as usize;
        let player = &self.t.players[index];
        let (id, roll) = (player.id, unit());
        if !player.connected {
            self.bring_back(index);
        } else if roll < 0.4 {
            let verb = if player.away { "returns" } else { "leaves" };
            self.perform(format!("{id} {verb}"));
        } else if roll < 0.75 {
            self.perform(format!("{id} drops"));
        } else if roll < 0.92 {
            self.resume(index);
        } else {
            self.kick();
        }
    }

    fn bring_back(&mut self, index: usize) {
        let player = &self.t.players[index];
        if !player.connected && chance(0.5) {
            self.resume(index);
        } else if !player.connected {
            self.perform(format!("{} reconnects", player.id));
        } else if player.away {
            self.perform(format!("{} returns", player.id));
        }
    }

    fn resume(&mut self, index: usize) {
        self.sessions += 1;
        let (id, new) = (self.t.players[index].id, format!("s{}", self.sessions));
        self.moves.push(format!("{id} resumes as {new}"));
        self.t.resume(id.as_str(), &new);
    }

    fn kick(&mut self) {
        let host = self.t.players.iter().find(|player| player.is_host).unwrap();
        let is_calm = self.t.phase == Phase::Playing && self.t.draw.is_none() && !self.t.settings.teams;
        if is_calm && host.connected && !host.away && self.t.players.len() > 2 {
            let guests: Vec<Id> =
                self.t.players.iter().filter(|player| !player.is_host).map(|player| player.id).collect();
            self.perform(format!("{} kicks {}", host.id, pick(&guests)));
        }
    }

    /// Something a client could send at a wrong moment.
    fn send_nonsense(&mut self) {
        let ids: Vec<Id> = self.t.players.iter().map(|player| player.id).collect();
        let (id, other) = (pick(&ids), pick(&ids));
        let before = self.cards().len();
        let refused = if id != other && chance(0.3) {
            let card = self.t.players[self.t.find(other).unwrap()].hand.first().map(|card| card.id.text().to_string());
            self.t.play_card(id, &card.unwrap_or_default(), None)
        } else {
            let requests = [
                "plays r99",
                "batches r98 r99",
                "takes r99",
                "joins 0",
                &format!("catches {id}"),
                &format!("swaps {id}"),
                &format!("kicks {id}"),
            ]
            .map(|request| format!("{id} {request}"));
            let line = pick(&[0, 1, 2, 3, 4, 5, 6]);
            self.moves.push(requests[line].clone());
            self.t.act(&requests[line])
        };
        assert!(refused.is_err(), "nonsense was accepted");
        assert_eq!(self.cards().len(), before, "nonsense changed the number of cards");
    }

    // ----- What must always be true -----

    fn cards(&self) -> Vec<&Card> {
        let t = &self.t;
        let event = t.deal.as_ref().and_then(|deal| deal.event.as_ref());
        let dealt: &[Card] = match event.map(|event| &event.kind) {
            Some(DealKind::Cards { cards, landed, .. }) => &cards[*landed..],
            Some(DealKind::Opening { card }) => std::slice::from_ref(card),
            _ => &[],
        };
        let reveal = t.draw.as_ref().and_then(|draw| draw.reveal.as_ref()).map(|reveal| &reveal.card);
        let hands = t.players.iter().flat_map(|player| &player.hand);
        t.draw_pile.iter().chain(&t.discard).chain(hands).chain(dealt).chain(reveal).collect()
    }

    fn check(&mut self) {
        for entry in self.t.log.between(self.log_seq, u32::MAX) {
            let message = text_of(at(&clients::read(entry), "message"));
            if let Some(rest) = message.strip_prefix("A fresh deck of ") {
                self.size += rest.split(' ').next().unwrap().parse::<usize>().unwrap();
            }
        }
        self.log_seq = self.t.seq;
        let cards = self.cards();
        assert_eq!(cards.len(), self.size, "a card was lost or made up");
        let ids: HashSet<String> = cards.iter().map(|card| card.id.text().to_string()).collect();
        assert_eq!(ids.len(), cards.len(), "two cards have the same id");
        if self.t.phase != Phase::Playing {
            return;
        }

        let is_seated = |id: Id| self.t.find(id).is_some_and(|index| self.t.players[index].rank == 0);
        let is_settled = self.t.chaos.is_none() && self.t.draw.is_none() && self.t.flipping.is_none();
        for player in &self.t.players {
            if let Some(drawn) = player.drawn {
                assert_eq!(player.seat, self.t.current_seat, "a drawn card outside of the turn");
                assert!(player.holds(drawn).is_some(), "a drawn card that is not in the hand");
            }
            if is_settled {
                assert!(!player.called_one || player.hand.len() == 1, "called One with more than one card");
                let goes_on = self.t.stack.is_some() || self.t.challenge.is_some();
                assert!(player.rank > 0 || !player.hand.is_empty() || goes_on, "plays on without cards");
            }
        }
        assert!(self.t.one_window.as_ref().is_none_or(|window| self.t.find(window.player).is_some()));
        assert!(self.t.stack.is_none_or(|stack| is_seated(stack.target)), "a penalty for nobody");
        if let Some(swap) = &self.t.swap {
            let named = [Some(swap.actor), swap.target].into_iter().flatten();
            assert!(named.chain(swap.eligible.iter().flatten().copied()).all(is_seated), "a swap with nobody");
        }
        assert!(
            self.t.paused || self.t.next_wake().is_some() || !self.legal_moves().is_empty(),
            "nothing is due and nobody can act"
        );
    }

    fn check_result(&self) {
        let t = &self.t;
        let winner = &t.players[t.find(t.round_winner.expect("a winner")).unwrap()];
        assert!(t.turn_deadline.is_none() && !t.paused && !t.is_busy());
        assert!(t.stack.is_none() && t.challenge.is_none() && t.one_window.is_none() && t.one_call.is_none());
        if t.settings.target == Target::LastStand && t.settings.mode != Mode::Chaos {
            let mut ranks = t.ranks();
            ranks.sort_unstable();
            assert_eq!(ranks, (1..=ranks.len() as u32).collect::<Vec<_>>());
        }
        if t.settings.teams {
            let points = |card: &Card| match crate::cards::points(t.settings.mode, card.value()) {
                crate::cards::Points::Number(points)
                | crate::cards::Points::Action(points)
                | crate::cards::Points::Wild(points) => points,
            };
            let (won, lost): (Vec<&Player>, Vec<&Player>) =
                t.players.iter().partition(|player| player.team == winner.team);
            let total: u32 = lost.iter().flat_map(|player| &player.hand).map(points).sum();
            let score = t.round_score.as_ref().unwrap();
            assert_eq!((score.team, score.total), (winner.team, total));
            assert!(won.iter().all(|player| player.score == winner.score));
        }
    }
}

fn random_item(mut items: Vec<String>) -> Option<String> {
    (!items.is_empty()).then(|| items.swap_remove((unit() * items.len() as f64) as usize))
}

#[test]
fn random_rounds_keep_every_promise() {
    let number = |name| std::env::var(name).ok().map(|text| text.parse::<usize>().expect("a number"));
    let seed = number("SIM_SEED").unwrap_or(1);
    let rounds = match number("SIM_ROUND") {
        Some(round) => round..round + 1,
        None => 0..number("SIM_ROUNDS").unwrap_or(200),
    };
    // Randomness belongs to a thread, so rounds do not disturb each other.
    std::thread::scope(|scope| {
        for worker in 0..WORKERS {
            let rounds = rounds.clone().filter(move |index| index % WORKERS == worker);
            scope.spawn(move || rounds.for_each(|index| play_round(seed, index)));
        }
    });
}

fn play_round(seed: usize, index: usize) {
    rng::seed((seed * 1_000_003 + index) as u64);
    let mut round = Round::new(index);
    if catch_unwind(AssertUnwindSafe(|| round.play())).is_err() {
        let last = &round.moves[round.moves.len().saturating_sub(12)..];
        let hands: Vec<String> = round.t.players.iter().map(|player| names(&player.hand)).collect();
        panic!(
            "SIM_SEED={seed} SIM_ROUND={index}, step {}\nsettings: {:?}\nhands: {hands:?}\nmoves: {}",
            round.steps,
            round.t.settings,
            last.join("; ")
        );
    }
}
