//! Chaos cards. An effect runs through phases, and `Game::chaos` holds the one that is running.

use super::*;
use crate::rng;

const PEEK_REVEAL_MS: i64 = 4_800;
const TIMESKIP_STEP_MS: i64 = 1_000;
const NUKE_COUNTDOWN_MS: i64 = 40_000;
const NUKE_DETONATION_MS: i64 = 2_800;

/// Optional parts of a Chaos animation.
#[derive(Default)]
struct Extra {
    targets: Option<Vec<Id>>,
    amount: Option<usize>,
    color: Option<Color>,
}

impl Extra {
    fn targets(ids: Vec<Id>) -> Self {
        Self { targets: Some(ids), ..Self::default() }
    }
}

impl Game {
    fn show_chaos(&mut self, extra: Extra) {
        let Some(chaos) = &self.chaos else { return };
        self.emit(Event {
            chain: Some(chaos.id),
            actor: Some(chaos.actor),
            chaos: Some((chaos.kind, chaos.phase)),
            time: Some((chaos.starts, chaos.resolves)),
            targets: extra.targets,
            amount: extra.amount,
            color: extra.color,
            ..Event::new(Show::Chaos)
        });
    }

    pub(super) fn start_chaos(&mut self, actor: usize, card: &Card) {
        let (kind, phase, duration) = match card.value().chaos_effect() {
            None => (Special::Throwup, ChaosPhase::Sequence, 0),
            Some(kind @ Special::Flashbang) => (kind, ChaosPhase::Sequence, 4_800),
            Some(kind) => (
                kind,
                ChaosPhase::Opening,
                match kind {
                    Special::Steal => 3_550,
                    Special::Favor => 2_250,
                    Special::Peek => 650,
                    Special::Timeskip => 4_900,
                    _ => 3_200,
                },
            ),
        };
        self.event_seq += 1;
        let mut chaos = Chaos {
            id: self.event_seq,
            kind,
            phase,
            actor: self.players[actor].id,
            target: None,
            chooser: None,
            eligible: None,
            affected: None,
            played: None,
            auto_targets: None,
            auto_index: 0,
            next_auto: None,
            countdown_ends: None,
            detonation_ends: None,
            punished: None,
            starts: self.now,
            resolves: self.now + duration,
        };
        let mut extra = Extra::default();
        match kind {
            Special::Throwup => {
                let color = card.color().or(self.active_color);
                let hand = self.players[actor].hand.iter();
                let affected: Vec<Card> =
                    hand.filter(|card| color.is_some() && card.color() == color).copied().collect();
                chaos.resolves += (1_100 + affected.len().min(24) as i64 * 90).max(1_900);
                extra = Extra { amount: Some(affected.len()), color, targets: None };
                chaos.affected = Some(affected);
            }
            Special::Flashbang => extra = Extra::targets(self.active_ids()),
            Special::Steal | Special::Favor => chaos.eligible = Some(self.chaos_targets(actor)),
            Special::Timeskip => chaos.auto_targets = Some(self.players_until(actor)),
            Special::Nuke => chaos.played = Some(Vec::new()),
            _ => {}
        }
        self.chaos = Some(chaos);
        self.current_seat = self.players[actor].seat;
        self.stop_turn();
        self.show_chaos(extra);
    }

    fn chaos_targets(&self, actor: usize) -> Vec<Id> {
        let is_target = |index: &usize| *index != actor && !self.players[*index].hand.is_empty();
        self.active().filter(is_target).map(|index| self.players[index].id).collect()
    }

    fn players_until(&self, actor: usize) -> Vec<Id> {
        let mut seat = self.players[actor].seat;
        let mut ids = Vec::new();
        for _ in 1..self.active().count() {
            seat = self.seat_after(seat, 1);
            match self.find_seat(seat) {
                Some(index) if index != actor => ids.push(self.players[index].id),
                _ => break,
            }
        }
        ids
    }

    /// Settles the hands an effect has changed. Returns whether the actor is done with this turn already.
    fn settle_chaos(&mut self, actor: usize) -> Res<bool> {
        self.sync_hands();
        if self.check_eliminations()? {
            return Ok(true);
        }
        if self.players[actor].hand.is_empty() && self.players[actor].rank == 0 {
            self.finish_player(actor)?;
            return Ok(true);
        }
        self.update_one_window(actor);
        Ok(self.phase != Phase::Playing)
    }

    pub(super) fn finish_chaos(&mut self, actor: usize) -> Res {
        self.chaos = None;
        let is_done = self.settle_chaos(actor)?;
        if self.phase != Phase::Playing {
            return Ok(());
        }
        // The effect may have finished the actor or moved the seat; the round still needs a live turn.
        if self.current()? == actor || !is_done { self.advance_turn(0) } else { self.set_turn_deadline() }
    }

    pub fn choose_chaos_target(&mut self, id: Id, target: Id) -> Res {
        self.ensure_playing()?;
        self.ensure_not_paused()?;
        let Some(chaos) = self.chaos.as_ref().filter(|chaos| chaos.phase == ChaosPhase::ChooseTarget) else {
            return fail("no_chaos_choice", "There is no Chaos target to choose.");
        };
        if chaos.chooser != Some(id) || chaos.actor != id {
            return fail("not_chaos_chooser", "Only the Chaos card player can choose this target.");
        }
        let chooser = self.player(id)?;
        self.players[chooser].ensure_interactive()?;
        let index = self.player(target)?;
        let is_eligible = chaos.eligible.as_ref().is_some_and(|ids| ids.contains(&target));
        if index == chooser || self.players[index].rank > 0 || self.players[index].hand.is_empty() || !is_eligible {
            return fail("invalid_chaos_target", "Choose a valid Chaos target.");
        }
        self.choose_target(index)
    }

    pub fn choose_chaos_card(&mut self, id: Id, card: &str) -> Res {
        self.ensure_playing()?;
        self.ensure_not_paused()?;
        let choice = self.chaos.as_ref().filter(|chaos| chaos.phase == ChaosPhase::ChooseCard);
        let Some((chooser, target)) = choice.and_then(|chaos| Some((chaos.chooser, chaos.target?))) else {
            return fail("no_chaos_card_choice", "There is no Chaos card to choose.");
        };
        if chooser != Some(id) {
            return fail("not_chaos_chooser", "Only the current Chaos chooser can choose this card.");
        }
        let chooser = self.player(id)?;
        self.players[chooser].ensure_interactive()?;
        let target = self.player(target)?;
        match self.players[target].find_card(card) {
            Some(index) => self.take_from(target, index),
            None => fail("invalid_chaos_card", "Choose a valid card from the target hand."),
        }
    }

    /// Everything about the running effect that a phase change needs: its kind, actor and target.
    fn chaos_parts(&self) -> Res<(Special, usize, Option<usize>)> {
        let Some(chaos) = &self.chaos else { return fail("no_chaos_choice", "There is no Chaos target to choose.") };
        let target = chaos.target.map(|id| self.player(id)).transpose()?;
        Ok((chaos.kind, self.player(chaos.actor)?, target))
    }

    fn enter(&mut self, phase: ChaosPhase, duration: i64, change: impl FnOnce(&mut Chaos)) {
        let now = self.now;
        if let Some(chaos) = &mut self.chaos {
            chaos.phase = phase;
            chaos.starts = now;
            chaos.resolves = now + duration;
            change(chaos);
        }
    }

    fn choose_target(&mut self, target: usize) -> Res {
        let (kind, actor, _) = self.chaos_parts()?;
        let id = self.players[target].id;
        self.enter(ChaosPhase::Opening, if kind == Special::Steal { 850 } else { 2_100 }, |chaos| {
            chaos.target = Some(id);
            chaos.chooser = None;
            chaos.eligible = None;
        });
        self.current_seat = self.players[actor].seat;
        self.turn_deadline = None;
        self.show_chaos(Extra::targets(vec![id]));
        let message = format!("{} chose {} for {}.", self.name(actor), self.name(target), kind.name());
        self.log(Log::Play, &message);
        Ok(())
    }

    /// Moves a card of the target to the actor.
    fn take_from(&mut self, target: usize, card: usize) -> Res {
        let (kind, actor, _) = self.chaos_parts()?;
        let card = self.players[target].hand.remove(card);
        self.players[actor].hand.push(card);
        let message = format!("{} received a card from {}.", self.name(actor), self.name(target));
        self.log(Log::Play, &message);
        self.enter(ChaosPhase::Sequence, if kind == Special::Steal { 3_400 } else { 2_150 }, |chaos| {
            chaos.chooser = None
        });
        self.current_seat = self.players[actor].seat;
        self.turn_deadline = None;
        self.show_chaos(Extra { amount: Some(1), ..Extra::targets(vec![self.players[target].id]) });
        Ok(())
    }

    fn begin_target_choice(&mut self, actor: usize) -> Res {
        let eligible = self.chaos_targets(actor);
        if eligible.is_empty() {
            return self.finish_chaos(actor);
        }
        let id = self.players[actor].id;
        let duration = self.players[actor].choice_ms();
        self.enter(ChaosPhase::ChooseTarget, duration, |chaos| {
            chaos.chooser = Some(id);
            chaos.eligible = Some(eligible);
        });
        self.current_seat = self.players[actor].seat;
        self.turn_deadline = Some(self.now + duration);
        self.show_chaos(Extra::default());
        Ok(())
    }

    fn begin_card_choice(&mut self, kind: Special, actor: usize, target: usize) -> Res {
        match self.players[target].hand.len() {
            0 => return self.finish_chaos(actor),
            1 => return self.take_from(target, 0),
            _ => {}
        }
        let chooser = if kind == Special::Steal { actor } else { target };
        let id = self.players[chooser].id;
        let duration = self.players[chooser].choice_ms();
        self.enter(ChaosPhase::ChooseCard, duration, |chaos| chaos.chooser = Some(id));
        self.current_seat = self.players[chooser].seat;
        self.turn_deadline = Some(self.now + duration);
        self.show_chaos(Extra::targets(vec![self.players[target].id]));
        Ok(())
    }

    fn begin_autoplay(&mut self) {
        let now = self.now;
        let targets = self.chaos.as_mut().and_then(|chaos| chaos.auto_targets.take()).unwrap_or_default();
        let plays = |id: &Id| self.find(*id).is_some_and(|index| self.players[index].rank == 0);
        let targets: Vec<Id> = targets.into_iter().filter(plays).collect();
        if let Some(first) = targets.first().and_then(|id| self.find(*id)) {
            self.current_seat = self.players[first].seat;
        }
        self.enter(ChaosPhase::Autoplay, targets.len().max(1) as i64 * TIMESKIP_STEP_MS, |chaos| {
            chaos.auto_targets = Some(targets.clone());
            chaos.next_auto = Some(now);
        });
        self.show_chaos(Extra::targets(targets));
    }

    pub(super) fn resolve_chaos(&mut self) -> Res<bool> {
        let Some(chaos) = self.chaos.as_ref().filter(|_| self.phase == Phase::Playing) else { return Ok(false) };
        let phase = chaos.phase;
        let due = match phase {
            ChaosPhase::Autoplay => chaos.next_auto.unwrap_or(0),
            ChaosPhase::Countdown => chaos.countdown_ends.unwrap_or(0),
            _ => chaos.resolves,
        };
        if due > self.now {
            return Ok(false);
        }
        let (kind, actor, target) = self.chaos_parts()?;
        match (phase, kind, target) {
            (ChaosPhase::Opening, Special::Nuke, _) => self.begin_countdown(actor)?,
            (ChaosPhase::Opening, Special::Peek, _) => {
                self.enter(ChaosPhase::Reveal, PEEK_REVEAL_MS, |_| {});
                self.show_chaos(Extra::targets(self.active_ids()));
            }
            (ChaosPhase::Opening, Special::Timeskip, _) => self.begin_autoplay(),
            (ChaosPhase::Opening, _, Some(target)) => self.begin_card_choice(kind, actor, target)?,
            (ChaosPhase::Opening, _, None) => self.begin_target_choice(actor)?,
            (ChaosPhase::ChooseTarget, ..) => match self.next_opponent_with_cards(actor)? {
                Some(target) => self.choose_target(target)?,
                None => self.finish_chaos(actor)?,
            },
            (ChaosPhase::ChooseCard, _, Some(target)) if !self.players[target].hand.is_empty() => {
                self.take_from(target, 0)?
            }
            (ChaosPhase::Autoplay, ..) => self.autoplay_step(actor)?,
            (ChaosPhase::Countdown, ..) => {
                // A draw, batch or flip moves the seat on its own, so detonating now could punish the wrong player.
                if self.draw.is_some() || self.batch.is_some() || self.flipping.is_some() {
                    return Ok(false);
                }
                self.detonate()?;
            }
            (ChaosPhase::Detonating, ..) => self.finish_nuke()?,
            (ChaosPhase::Sequence, Special::Steal, Some(target)) => {
                self.chaos = None;
                self.turn_deadline = None;
                self.log(Log::Draw, &format!("{} drew 2 cards after Steal.", self.name(target)));
                let actor = self.players[actor].id;
                self.queue_draw(target, 2, Reason::Penalty, Then::FinishChaos { actor })?;
            }
            (ChaosPhase::Sequence, Special::Favor, Some(target)) => {
                if self.players[target].hand.is_empty() && self.players[target].rank == 0 {
                    self.finish_player(target)?;
                }
                if self.phase == Phase::Playing {
                    self.current_seat = self.players[actor].seat;
                    self.finish_chaos(actor)?;
                }
            }
            (ChaosPhase::Sequence, Special::Timeskip, _) => self.finish_timeskip(actor)?,
            (ChaosPhase::Sequence, Special::Throwup, _) => {
                self.throw_up(actor);
                self.finish_chaos(actor)?;
            }
            (ChaosPhase::Sequence, Special::Flashbang, _) => {
                self.mix_hands();
                // The last card can leave the empty hand with somebody other than the actor.
                let emptied = self.active().find(|index| *index != actor && self.players[*index].hand.is_empty());
                if let Some(emptied) = emptied {
                    self.finish_player(emptied)?;
                }
                if self.phase == Phase::Playing {
                    self.finish_chaos(actor)?;
                }
            }
            _ => self.finish_chaos(actor)?,
        }
        Ok(true)
    }

    fn throw_up(&mut self, actor: usize) {
        let affected = self.chaos.as_mut().and_then(|chaos| chaos.affected.take()).unwrap_or_default();
        let is_affected = |card: &mut Card| affected.iter().any(|other| other.id == card.id);
        let before = self.discard.len();
        self.discard.extend(self.players[actor].hand.extract_if(.., is_affected));
        let count = self.discard.len() - before;
        if count > 0 {
            let plural = if count == 1 { "" } else { "s" };
            self.log(Log::Play, &format!("{} threw up {count} card{plural}.", self.name(actor)));
        }
    }

    fn mix_hands(&mut self) {
        let players: Vec<usize> = self.active().collect();
        if players.len() < 2 {
            return;
        }
        let mut hands: Vec<Vec<Card>> =
            players.iter().map(|index| std::mem::take(&mut self.players[*index].hand)).collect();
        rng::shuffle(&mut hands);
        for (index, hand) in players.into_iter().zip(hands) {
            self.players[index].hand = hand;
        }
        self.log(Log::Play, "Flashbang shuffled every active hand.");
    }

    // ----- Time Skip -----

    fn autoplay_step(&mut self, actor: usize) -> Res {
        let Some(chaos) = &mut self.chaos else { return Ok(()) };
        let next = chaos.auto_targets.as_ref().and_then(|targets| targets.get(chaos.auto_index)).copied();
        let Some(next) = next else {
            self.enter(ChaosPhase::Sequence, TIMESKIP_STEP_MS, |chaos| chaos.next_auto = None);
            self.seat_actor(actor);
            self.show_chaos(Extra::targets(vec![self.players[actor].id]));
            return Ok(());
        };
        chaos.auto_index += 1;
        chaos.next_auto = Some(self.now + TIMESKIP_STEP_MS);
        let player = self.player(next)?;
        self.current_seat = self.players[player].seat;
        self.autoplay_turn(player)?;
        self.check_eliminations()?;
        Ok(())
    }

    fn seat_actor(&mut self, actor: usize) {
        let Player { seat, rank, .. } = self.players[actor];
        self.current_seat = if rank > 0 { self.seat_after(seat, 1) } else { seat };
    }

    fn autoplay_turn(&mut self, index: usize) -> Res {
        if self.players[index].rank > 0 {
            return Ok(());
        }
        let top = self.top()?;
        let after_chaos_card = top.color().is_none() && top.value().chaos_effect().is_some();
        let active = self.active_color;
        let fits = |card: &Card| {
            let matches = active.is_some() && (card.color() == active || card.value() == top.value());
            !card.is_nuke_blocked() && (after_chaos_card || matches)
        };
        let Some(position) = self.players[index].hand.iter().position(fits) else {
            let card = self.take_card();
            self.players[index].hand.push(card);
            self.log(Log::Draw, &format!("{} auto-drew during Time Skip.", self.name(index)));
            return Ok(());
        };
        let player = &mut self.players[index];
        let card = player.hand.remove(position);
        player.called_one = false;
        self.discard.push(card);
        self.active_color = card.color().or(self.active_color);
        let message = format!("{} auto-played {} during Time Skip.", self.name(index), card.label());
        self.log_with(Log::Play, &message, self.played_event(index, card.value()));
        if self.players[index].hand.is_empty() {
            self.finish_player(index)?;
        }
        Ok(())
    }

    fn finish_timeskip(&mut self, actor: usize) -> Res {
        self.chaos = None;
        self.settle_chaos(actor)?;
        if self.phase != Phase::Playing {
            return Ok(());
        }
        self.seat_actor(actor);
        self.set_turn_deadline()?;
        self.log(Log::Skip, &format!("{}'s Time Skip returned the turn.", self.name(actor)));
        Ok(())
    }

    // ----- Nuke -----

    fn begin_countdown(&mut self, actor: usize) -> Res {
        let ends = self.now + NUKE_COUNTDOWN_MS;
        self.enter(ChaosPhase::Countdown, NUKE_COUNTDOWN_MS, |chaos| chaos.countdown_ends = Some(ends));
        let is_done = self.settle_chaos(actor)?;
        if self.phase != Phase::Playing || self.chaos.is_none() {
            return Ok(());
        }
        if !is_done || self.current()? == actor {
            self.advance_turn(0)?;
        } else {
            self.set_turn_deadline()?;
        }
        self.show_chaos(Extra::default());
        Ok(())
    }

    pub(super) fn record_nuke_cards(&mut self, cards: &[Card]) {
        if let Some(chaos) = self.chaos.as_mut().filter(|chaos| chaos.is_nuke_countdown()) {
            let played = chaos.played.get_or_insert_default();
            for card in cards {
                if !played.iter().any(|known| known.id == card.id) {
                    played.push(*card);
                }
            }
        }
    }

    fn detonate(&mut self) -> Res {
        let punished = self.current()?;
        let id = self.players[punished].id;
        let ends = self.now + NUKE_DETONATION_MS;
        self.enter(ChaosPhase::Detonating, NUKE_DETONATION_MS, |chaos| {
            chaos.punished = Some(id);
            chaos.detonation_ends = Some(ends);
            chaos.countdown_ends = None;
        });
        self.stop_turn();
        let amount = self.chaos.as_ref().and_then(|chaos| chaos.played.as_ref()).map_or(0, Vec::len);
        self.show_chaos(Extra { amount: Some(amount), ..Extra::targets(vec![id]) });
        Ok(())
    }

    fn finish_nuke(&mut self) -> Res {
        let Some(chaos) = self.chaos.take() else { return Ok(()) };
        let punished = match chaos.punished {
            Some(id) => self.player(id)?,
            None => self.current()?,
        };
        let played = chaos.played.unwrap_or_default();
        let was_played = |card: &mut Card| played.iter().any(|other| other.id == card.id);
        let mut collected: Vec<Card> = self.discard.extract_if(.., was_played).collect();
        // After a reshuffle every discard can be a countdown card, and play needs one to match.
        if self.discard.is_empty() {
            self.discard.extend(collected.pop());
        }
        let count = collected.len();
        self.players[punished].hand.extend(collected);
        self.players[punished].drawn = None;
        // A stack built during the countdown is made of the cards that just moved into the punished hand.
        let winner = self.stack.take().and_then(|stack| stack.winner);
        self.challenge = None;
        self.sync_hand(punished);
        let plural = if count == 1 { "" } else { "s" };
        self.log(Log::Draw, &format!("{} took {count} Nuke countdown card{plural}.", self.name(punished)));
        if let Some(winner) = winner {
            let winner = self.player(winner)?;
            return self.finish_player(winner);
        }
        if self.check_eliminations()? {
            return Ok(());
        }
        self.current_seat = self.seat_after(self.players[punished].seat, 1);
        self.set_turn_deadline()
    }
}
