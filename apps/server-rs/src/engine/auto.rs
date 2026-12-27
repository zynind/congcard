//! What happens without anybody pressing a button: timers, bots and covering for absent players.

use super::*;

const ACTION_DELAY_MS: i64 = 1_400;

impl Game {
    // ----- When to look again -----

    /// When the room next needs `tick`; nothing while it waits for people only.
    pub fn next_wake(&self) -> Option<i64> {
        match self.phase {
            Phase::Lobby | Phase::RoundEnd | Phase::GameEnd => None,
            Phase::Dealing => {
                let deal = self.deal.as_ref()?;
                deal.event.as_ref().map_or(deal.deadline, |event| Some(event.next_change()))
            }
            Phase::Playing if self.paused => None,
            Phase::Playing => {
                let turn = self.turn_wake();
                self.effect_wakes().into_iter().flatten().chain(turn).min()
            }
        }
    }

    /// When each running effect is due.
    fn effect_wakes(&self) -> [Option<i64>; 7] {
        let moves = self.draw.is_some() || self.batch.is_some() || self.flipping.is_some();
        let chaos = self.chaos.as_ref().and_then(|chaos| match chaos.phase {
            // The Nuke waits for a draw, batch or flip to land.
            ChaosPhase::Countdown if moves => None,
            ChaosPhase::Countdown => chaos.countdown_ends,
            ChaosPhase::Autoplay => Some(chaos.next_auto.unwrap_or(self.now)),
            _ => Some(chaos.resolves),
        });
        [
            self.batch.as_ref().map(|batch| batch.resolves),
            self.flipping.as_ref().map(|flip| flip.resolves),
            self.swap.as_ref().map(|swap| swap.resolves),
            chaos,
            self.draw.as_ref().and_then(|draw| self.draw_wake(draw)),
            self.one_call.as_ref().map(|call| call.resolves),
            self.one_window.as_ref().and_then(|window| self.one_wake(window)),
        ]
    }

    fn draw_wake(&self, draw: &Draw) -> Option<i64> {
        let revealed = draw.reveal.as_ref().map(|reveal| reveal.starts + REVEAL_MS);
        let is_absent =
            || self.find(draw.player).is_some_and(|index| !self.players[index].connected || self.players[index].away);
        draw.settles
            .or(revealed)
            .or_else(|| if draw.mode == DrawMode::Auto || is_absent() { Some(self.now) } else { draw.deadline })
    }

    fn one_wake(&self, window: &OneWindow) -> Option<i64> {
        let is_called = self.one_call.as_ref().is_some_and(|call| call.player == window.player);
        let ends = match &self.one_catch {
            Some(claim) => Some(claim.resolves),
            None if is_called => None,
            None => Some(self.bot_plan_at().unwrap_or(i64::MAX).min(window.deadline + 1)),
        };
        let owner = self.find(window.player).filter(|owner| self.auto_calls_one(*owner));
        [ends, owner.map(|_| window.opens)].into_iter().flatten().min()
    }

    fn turn_wake(&self) -> Option<i64> {
        if self.is_busy() || self.one_call.is_some() || self.one_window.is_some() {
            return None;
        }
        let actor = if let Some(challenge) = &self.challenge {
            self.find(challenge.challenger)
        } else if let Some(stack) = &self.stack {
            let target = self.find(stack.target);
            if target.is_some_and(|target| stack.challenge.is_none() && !self.can_answer_stack(target, stack)) {
                return Some(self.now);
            }
            target
        } else {
            self.find_seat(self.current_seat)
        };
        let acts = actor.filter(|index| self.is_automatic(*index));
        let automatic = acts.map(|_| self.auto_pending.map_or(self.now, |since| since + ACTION_DELAY_MS));
        [automatic, self.turn_deadline].into_iter().flatten().min()
    }

    // ----- Doing what is due -----

    /// Returns whether anything visible changed.
    pub fn tick(&mut self) -> Res<bool> {
        match self.phase {
            Phase::Lobby | Phase::RoundEnd | Phase::GameEnd => return Ok(false),
            Phase::Dealing => return self.resolve_deal(),
            Phase::Playing => {}
        }
        if self.chaos.is_none() && self.is_ordinary_turn() {
            return Ok(false);
        }
        let mut changed = self.resolve_batch()?;
        changed |= self.resolve_chaos()?;
        changed |= self.resolve_swap()?;
        changed |= self.resolve_flip()?;
        changed |= self.resolve_draw()?;
        changed |= self.resolve_one_call()?;
        changed |= self.resolve_one_catch()?;
        if self.bot_plan_at().is_some_and(|at| self.now >= at) {
            self.play_bot_plan()?;
            changed = true;
        }
        changed |= self.expire_one_window()?;
        if self.is_ordinary_turn() {
            return Ok(changed);
        }
        changed |= self.play_automatic_turns()?;
        changed |= self.time_out()?;
        changed |= self.play_automatic_turns()?;
        Ok(changed)
    }

    /// A present person has the turn, their time is running, and nothing else is going on.
    fn is_ordinary_turn(&self) -> bool {
        let waits = self.is_busy()
            || self.one_call.is_some()
            || self.one_window.is_some()
            || self.challenge.is_some()
            || self.stack.is_some();
        let has_person = || self.find_seat(self.current_seat).is_some_and(|index| self.players[index].can_deal());
        self.phase == Phase::Playing
            && !self.paused
            && !waits
            && self.turn_deadline.is_some_and(|deadline| self.now < deadline)
            && has_person()
            && self.players.iter().filter(|player| player.is_available()).nth(1).is_some()
    }

    fn is_automatic(&self, index: usize) -> bool {
        let player = &self.players[index];
        let is_covered = self.settings.absent != Absent::None && player.auto_play && (!player.connected || player.away);
        player.rank == 0 && (player.is_bot || is_covered)
    }

    /// So that absent players are not left to be caught while the automation covers their hand.
    fn auto_calls_one(&self, owner: usize) -> bool {
        let player = &self.players[owner];
        self.settings.absent == Absent::Autoplay
            && self.settings.auto_call
            && self.is_automatic(owner)
            && !player.called_one
            && player.hand.len() == 1
    }

    /// Starts the short delay before an automatic move, or reports that it is over.
    fn action_delay_is_over(&mut self) -> bool {
        match self.auto_pending {
            None => {
                self.auto_pending = Some(self.now);
                false
            }
            Some(since) if self.now - since < ACTION_DELAY_MS => false,
            Some(_) => {
                self.auto_pending = None;
                true
            }
        }
    }

    fn play_automatic_turns(&mut self) -> Res<bool> {
        let (paused, mut changed) = self.sync_pause()?;
        if paused {
            return Ok(changed);
        }
        changed = false;
        if self.is_busy() {
            return Ok(changed);
        }

        // A chain of automatic turns also needs room for One calls and stacks.
        for _ in 0..self.players.len() * 2 + 5 {
            if self.phase != Phase::Playing || self.one_call.is_some() || self.one_catch.is_some() {
                return Ok(changed);
            }
            if let Some(window) = &self.one_window
                && let Some(owner) = self.find(window.player)
                && (window.opens..=window.deadline).contains(&self.now)
                && self.auto_calls_one(owner)
            {
                self.call_one(window.player, true)?;
                changed = true;
                continue;
            }
            if self.has_one_window() {
                return Ok(changed);
            }

            if let Some(challenge) = &self.challenge {
                let id = challenge.challenger;
                let challenger = self.player(id)?;
                if !self.is_automatic(challenger) {
                    return Ok(changed);
                }
                if !self.action_delay_is_over() {
                    return Ok(true);
                }
                self.resolve_challenge(id, false, true)?;
                changed = true;
                continue;
            }

            let mut index = self.current()?;
            if let Some(stack) = self.stack {
                // Only the target of a stack may act, so a seat that drifted away would block the room.
                if let Some(target) =
                    self.find(stack.target).filter(|target| self.players[*target].rank == 0 && *target != index)
                {
                    self.current_seat = self.players[target].seat;
                    self.set_turn_deadline()?;
                    index = self.current()?;
                    changed = true;
                }
                if self.settle_stack()? {
                    changed = true;
                    continue;
                }
            }
            if !self.is_automatic(index) {
                if self.stack.is_none() {
                    self.auto_pending = None;
                }
                return Ok(changed);
            }
            if !self.action_delay_is_over() {
                return Ok(true);
            }
            self.act_for(index)?;
            changed = true;
        }
        Ok(changed)
    }

    fn act_for(&mut self, index: usize) -> Res {
        let player = &self.players[index];
        let id = player.id;
        let plays_cards = player.is_bot || self.settings.absent == Absent::Autoplay;
        if let Some(stack) = self.stack {
            let stacks = player.hand.iter().find(|card| self.stacks_on(card, &stack));
            let answer = stacks.or_else(|| player.hand.iter().find(|card| self.answers_stack(card, &stack)));
            return match answer.filter(|_| plays_cards).copied() {
                Some(card) => self.play(id, Some(card.id), self.auto_color(index, &card), true),
                None => self.draw_stack(index),
            };
        }

        let how = match (player.is_bot, player.away) {
            (true, _) => "passed after drawing",
            (false, true) => "auto-passed while away",
            (false, false) => "auto-passed while disconnected",
        };
        let choice = match player.drawn {
            _ if !plays_cards => None,
            Some(drawn) => player.holds(drawn).filter(|card| self.is_playable_now(card).unwrap_or(false)),
            None => self.best_card(index)?,
        };
        match (choice.copied(), player.drawn) {
            (Some(card), _) => self.play(id, Some(card.id), self.auto_color(index, &card), true),
            // Drawing first lets every client show the card before the play or pass that follows.
            (None, None) => self.draw_card(id, true),
            (None, Some(_)) => self.pass_drawn(index, how),
        }
    }

    /// Saves Wilds: colored matches first, then a Wild, then Wilds with a penalty.
    fn best_card(&self, index: usize) -> Res<Option<&Card>> {
        self.top()?;
        let rank = |card: &&Card| match card.value() {
            WILD3 | WILD4 | WILD_COLOR => 2,
            WILD => 1,
            _ => 0,
        };
        let hand = self.players[index].hand.iter();
        Ok(hand.filter(|card| self.is_playable_now(card).unwrap_or(false)).min_by_key(rank))
    }

    /// The color the player holds most of, for cards that need one.
    fn auto_color(&self, index: usize, card: &Card) -> Option<Color> {
        if !card.value().needs_color() {
            return None;
        }
        let held = |color: Color| {
            let hand = self.players[index].hand.iter();
            hand.filter(|other| other.id != card.id && other.color() == Some(color)).count()
        };
        // The first of equal colors wins, so the comparison runs from the back.
        let best = self.colors().into_iter().rev().max_by_key(|color| held(*color));
        Some(best.filter(|color| held(*color) > 0).unwrap_or_else(|| self.random_color()))
    }

    fn time_out(&mut self) -> Res<bool> {
        let (paused, changed) = self.sync_pause()?;
        if paused {
            return Ok(changed);
        }
        let is_over = self.turn_deadline.is_some_and(|deadline| self.now >= deadline);
        if self.phase != Phase::Playing || !is_over || self.is_busy() {
            return Ok(false);
        }
        if let Some(call) = &self.one_call {
            let is_due = self.now >= call.resolves;
            if is_due {
                self.finalize_one_call();
            }
            return Ok(is_due);
        }
        if self.has_one_window() {
            return Ok(false);
        }

        // An unanswered challenge counts as declined.
        let challenger = self.challenge.as_ref().map(|challenge| challenge.challenger);
        let index = match challenger {
            Some(id) => self.player(id)?,
            None => self.current()?,
        };
        let player = &mut self.players[index];
        if !player.connected && player.rank == 0 {
            player.missed_turns += 1;
        }
        if let Some(id) = challenger {
            self.resolve_challenge(id, false, true)?;
        } else if self.stack.is_some() {
            self.draw_stack(index)?;
        } else if player.drawn.is_some() {
            self.pass_drawn(index, "passed after drawing")?;
        } else {
            self.current_seat = self.seat_after(self.players[index].seat, 1);
            self.log(Log::Draw, &format!("{} timed out and drew one card.", self.name(index)));
            self.queue_draw(index, 1, Reason::Timeout, Then::NextTurn { offender: None, keep_one: false })?;
        }
        Ok(true)
    }

    // ----- Chat -----

    pub fn ensure_can_emote(&self, id: Id) -> Res<usize> {
        let index = self.player(id)?;
        self.players[index].ensure_interactive()?;
        Ok(index)
    }

    pub fn ensure_can_chat(&self, id: Id) -> Res<usize> {
        let index = self.ensure_can_emote(id)?;
        if !matches!(self.phase, Phase::RoundEnd | Phase::GameEnd) {
            return fail("chat_closed", "Chat opens when the round is over.");
        }
        Ok(index)
    }
}

impl DealEvent {
    fn next_change(&self) -> i64 {
        match &self.kind {
            DealKind::Cards { cards, landed, interval, .. } if *landed < cards.len() => {
                self.resolves.min(self.starts + *landed as i64 * interval + deal::FLIGHT_MS)
            }
            _ => self.resolves,
        }
    }
}
