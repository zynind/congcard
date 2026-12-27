//! Playing cards: single cards, batches, draw penalties, stacks, challenges and flips.

use super::*;
use crate::cards::is_playable;

const BATCH_FLIGHT_MS: i64 = 800;
const FLIP_STEP_MS: i64 = 650;
const FLIP_SETTLE_MS: i64 = 520;

/// Cards of one value that have just landed on the pile.
struct Played {
    value: Val,
    count: u32,
    /// How loud the animation is.
    level: usize,
    /// Whether a Wild Draw was a bluff.
    guilty: bool,
    /// Jumped into a stack, which starts over and cannot be challenged.
    restarts_stack: bool,
    /// Already went out before this stack started over.
    winner: Option<Id>,
}

impl Game {
    // ----- A single card -----

    pub fn play_card(&mut self, id: Id, card: &str, color: Option<Color>) -> Res {
        let held = self.find(id).and_then(|index| {
            let player = &self.players[index];
            player.find_card(card).map(|position| player.hand[position].id)
        });
        self.play(id, held, color, false)
    }

    /// `card` is empty when the player does not hold the card they named.
    pub(super) fn play(&mut self, id: Id, card: Option<CardId>, color: Option<Color>, automated: bool) -> Res {
        self.ensure_turn_actions()?;
        let current = self.current()?;
        let index = self.player(id)?;
        if !automated {
            self.players[index].ensure_interactive()?;
        }
        let out_of_turn = index != current;
        if out_of_turn && !self.can_jump_in(index, card)? {
            return fail("not_your_turn", "It is not your turn.");
        }
        let player = &self.players[index];
        player.ensure_in_round()?;
        if player.drawn.is_some() && player.drawn != card {
            return fail("drawn_card_only", "You can only play the card you just drew.");
        }
        let Some(position) = card.and_then(|id| player.hand.iter().position(|card| card.id == id)) else {
            return fail("card_not_found", "That card is not in your hand.");
        };
        let card = player.hand[position];
        // Any other card brings its own color, or leaves the color open.
        let color = color.filter(|_| card.value().needs_color());
        let top = self.top()?;
        if self.active_color.is_none() && !self.is_any_color_open(&top) {
            return fail("missing_color", "The active color is missing.");
        }

        let into_stack = out_of_turn && self.stack.is_some();
        let stack = self.stack.filter(|_| !into_stack);
        let answers = stack.is_some_and(|stack| stack.target == id && self.answers_stack(&card, &stack));
        if self.challenge.is_some() && !(answers && stack.is_some_and(|stack| stack.challenge.is_some())) {
            self.ensure_no_challenge()?;
        }
        if stack.is_some() && !answers {
            return fail("invalid_card", "That card cannot answer the pending draw penalty.");
        }
        let previous = self.active_color.or(card.color()).unwrap_or(Color::Red);
        if stack.is_none() && !is_playable(self.settings.mode, &card, self.active_color.unwrap_or(Color::Red), &top) {
            return fail("invalid_card", "That card cannot be played now.");
        }
        if card.value().needs_color() && color.is_none() {
            return fail("color_required", "Choose a color for this Wild card.");
        }
        self.ensure_not_nuke_blocked(&[card])?;
        self.ensure_color_on_side(color)?;
        self.ensure_no_one_window()?;

        let is_challengeable = matches!(card.value(), WILD3 | WILD4);
        let guilty = is_challengeable && player_has_color(&self.players[index].hand, previous);
        let mut winner = None;
        if into_stack {
            winner = self.stack.take().and_then(|stack| stack.winner);
            self.challenge = None;
        }
        // Only an accepted jump-in may take the turn.
        if out_of_turn {
            self.players[current].drawn = None;
            self.current_seat = self.players[index].seat;
        }
        let player = &mut self.players[index];
        player.hand.remove(position);
        player.drawn = None;
        self.discard.push(card);
        self.record_nuke_cards(&[card]);
        if card.color().is_some() || card.value().chaos_effect().is_some() {
            self.active_color = card.color();
        }
        self.active_color = color.or(self.active_color);
        self.update_one_window_for(index, card.value());
        let message = format!("{} played {}.", self.name(index), card.label());
        self.log_with(Log::Play, &message, self.played_event(index, card.value()));

        match stack {
            Some(stack) if self.stacks_on(&card, &stack) => {
                let amount = card.value().stack_amount().unwrap_or(0);
                self.extend_stack(index, stack, amount, self.active_color)?;
            }
            Some(stack) => self.deflect_stack(index, stack, &card)?,
            None => {
                let level = self.run_level(card.value());
                let played =
                    Played { value: card.value(), count: 1, level, guilty, restarts_stack: into_stack, winner };
                self.apply_played(index, &card, &played)?;
            }
        }
        self.finish_if_empty(index)
    }

    pub(super) fn played_event(&self, index: usize, value: Val) -> Event {
        Event {
            actor: Some(self.players[index].id),
            value: Some(value),
            color: self.active_color,
            level: Some(self.run_level(value)),
            ..Event::new(Show::CardPlayed)
        }
    }

    fn finish_if_empty(&mut self, index: usize) -> Res {
        let waits = self.challenge.is_some() || self.stack.is_some() || self.is_busy();
        let player = &self.players[index];
        if self.phase == Phase::Playing && player.rank == 0 && player.hand.is_empty() && !waits {
            self.finish_player(index)?;
        }
        Ok(())
    }

    fn is_any_color_open(&self, top: &Card) -> bool {
        self.settings.mode == Mode::Chaos && top.color().is_none() && top.value().chaos_effect().is_some()
    }

    fn ensure_not_nuke_blocked(&self, cards: &[Card]) -> Res {
        if self.nuke_counts_down() && cards.iter().any(Card::is_nuke_blocked) {
            return fail("nuke_blocked_card", "Wild and Chaos cards are blocked during the Nuke countdown.");
        }
        Ok(())
    }

    fn ensure_color_on_side(&self, color: Option<Color>) -> Res {
        if color.is_some_and(|color| !self.colors().contains(&color)) {
            return fail("invalid_color", "That color is not active on this side.");
        }
        Ok(())
    }

    /// Whether the rules let this card be played on the pile right now.
    pub(super) fn is_playable_now(&self, card: &Card) -> Res<bool> {
        let top = self.top()?;
        let has_color = self.active_color.is_some() || self.is_any_color_open(&top);
        let is_blocked = self.nuke_counts_down() && card.is_nuke_blocked();
        let active = self.active_color.unwrap_or(Color::Red);
        Ok(has_color && !is_blocked && is_playable(self.settings.mode, card, active, &top))
    }

    fn can_jump_in(&self, index: usize, card: Option<CardId>) -> Res<bool> {
        let player = &self.players[index];
        if !self.settings.jump_in || self.challenge.is_some() || player.drawn.is_some() || player.rank > 0 {
            return Ok(false);
        }
        let top = self.top()?;
        let Some(card) = card.and_then(|id| player.holds(id)) else { return Ok(false) };
        let joins_stack = |stack: &Stack| {
            self.settings.stacking && card.value().stack_amount().is_some() && !self.reaches_winner(player.id, stack)
        };
        Ok(card.face == top.face && self.stack.as_ref().is_none_or(joins_stack))
    }

    /// What the cards on the pile do to the table.
    fn apply_played(&mut self, index: usize, card: &Card, played: &Played) -> Res {
        let &Played { value, count, level, .. } = played;
        let actor = Some(self.players[index].id);
        let seat = self.players[index].seat;
        match value {
            SKIP => {
                let skipped = self.at_seat(self.seat_after(seat, 1))?;
                let message = format!("{} was skipped.", self.name(skipped));
                self.log_with(
                    Log::Skip,
                    &message,
                    Event {
                        actor,
                        targets: Some(vec![self.players[skipped].id]),
                        amount: Some(1),
                        level: Some(level),
                        ..Event::new(Show::Skip)
                    },
                );
                return self.advance_turn(1);
            }
            REVERSE => {
                self.clockwise = !self.clockwise;
                self.log_with(
                    Log::Reverse,
                    "Turn direction changed.",
                    Event { actor, amount: Some(1), level: Some(level), ..Event::new(Show::Reverse) },
                );
                return self.advance_turn(usize::from(self.active().count() == 2));
            }
            FLIP => return self.schedule_flip(index, count, false),
            _ if value.stack_amount().is_some() => return self.apply_penalty(index, played),
            WILD => self.log_wild(actor, level),
            _ => {}
        }
        if !value.is_batchable() {
            self.start_chaos(index, card);
            return Ok(());
        }
        if self.start_swap(index, value)? { Ok(()) } else { self.advance_turn(0) }
    }

    fn log_wild(&mut self, actor: Option<Id>, level: usize) {
        let color = self.active_color;
        let message = format!("Active color is {}.", color.map_or("undefined", Color::name));
        self.log_with(Log::Wild, &message, Event { actor, color, level: Some(level), ..Event::new(Show::Wild) });
    }

    /// Draw cards and Wild Draws. The target draws, gets to answer, or gets to challenge.
    fn apply_penalty(&mut self, index: usize, played: &Played) -> Res {
        let &Played { value, count, level, guilty, .. } = played;
        let offender = self.players[index].id;
        let total = count * value.stack_amount().unwrap_or(0);
        let hunt = self.active_color.filter(|_| value == WILD_COLOR);
        // Playing the last card is only a risk when it was a bluff.
        let is_certain = self.players[index].hand.is_empty() && !guilty;
        let is_wild_draw = matches!(value, WILD3 | WILD4);
        let challenge = (is_wild_draw && self.settings.challenge && !played.restarts_stack && !is_certain)
            .then(|| self.active_color.unwrap_or(Color::Red));

        // With either rule on, the target gets a chance to answer before the cards are drawn.
        if self.settings.stacking || self.settings.deflect {
            return self.start_stack(index, played, total, hunt, challenge);
        }

        let seat = self.seat_after(self.players[index].seat, 1);
        let target = self.at_seat(seat)?;
        let target_id = self.players[target].id;
        if let Some(color) = challenge {
            self.challenge =
                Some(Challenge { kind: value, offender, challenger: target_id, color, amount: total, guilty });
            self.current_seat = seat;
            self.set_turn_deadline()?;
            let message = format!("{} must choose whether to challenge.", self.name(target));
            self.log_with(Log::Wild, &message, Event::new(Show::Wild));
            return Ok(());
        }

        self.current_seat = self.seat_after(seat, 1);
        let then = Then::NextTurn { offender: Some(offender), keep_one: false };
        if let Some(color) = hunt {
            return self.queue_hunt(target, color, total, then);
        }
        if value.needs_color() {
            let message = format!("{} took {total} cards.", self.name(target));
            self.log_with(Log::Challenge, &message, Event::new(Show::Challenge));
        } else {
            let message = format!("{} drew {total} cards.", self.name(target));
            self.log_with(
                Log::Draw,
                &message,
                Event {
                    actor: Some(offender),
                    targets: Some(vec![target_id]),
                    amount: Some(total as usize),
                    level: Some(level),
                    ..Event::new(Show::Penalty)
                },
            );
        }
        self.queue_draw(target, total, Reason::Penalty, then)
    }

    // ----- Batches -----

    pub fn play_batch(&mut self, id: Id, ids: &[&str], color: Option<Color>) -> Res {
        self.ensure_turn_actions()?;
        if !self.settings.batch {
            return fail("batch_disabled", "Batch Cards are disabled for this room.");
        }
        let index = self.current()?;
        if self.players[index].id != id {
            return fail("not_your_turn", "It is not your turn.");
        }
        self.players[index].ensure_interactive()?;
        self.players[index].ensure_in_round()?;
        self.ensure_no_one_window()?;

        // After drawing, the player committed to the drawn card, so a batch must include it.
        let player = &self.players[index];
        if player.drawn.is_some_and(|drawn| !ids.contains(&drawn.text().as_str())) {
            return fail("drawn_card_only", "You can only play the card you just drew.");
        }
        if ids.len() < 2 || (1..ids.len()).any(|at| ids[..at].contains(&ids[at])) {
            return fail("invalid_batch", "Choose at least two different cards for a batch.");
        }
        let cards = ids.iter().map(|id| player.find_card(id).map(|position| player.hand[position]));
        let Some(cards) = cards.collect::<Option<Vec<Card>>>() else {
            return fail("card_not_found", "A selected batch card is not in your hand.");
        };
        let value = cards[0].value();
        if cards.iter().any(|card| card.value() != value) {
            return fail("invalid_batch", "Every card in a batch must have the same value.");
        }
        if !value.is_batchable() {
            return fail("invalid_batch", "Chaos special cards cannot be batched.");
        }
        self.ensure_not_nuke_blocked(&cards)?;
        if value.needs_color() && color.is_none() {
            return fail("color_required", "Choose a color for this Wild batch.");
        }
        if !value.needs_color() && color.is_some() {
            return fail("invalid_batch", "Only Wild batches may declare a color.");
        }
        self.ensure_color_on_side(color)?;

        let active = self.active_color.unwrap_or(Color::Red);
        if let Some(stack) = &self.stack {
            if stack.target != id || cards.iter().any(|card| !self.stacks_on(card, stack)) {
                return fail("invalid_card", "Only matching draw cards can be batched onto this stack.");
            }
        } else {
            self.ensure_no_challenge()?;
            let top = self.top()?;
            if self.active_color.is_none() && !self.is_any_color_open(&top) {
                return fail("missing_color", "The active color is missing.");
            }
            if !is_playable(self.settings.mode, &cards[0], active, &top) {
                return fail("invalid_card", "The first card in that batch cannot be played now.");
            }
        }

        let kept: Vec<Card> = player.hand.iter().filter(|card| !cards.contains(card)).copied().collect();
        let guilty = matches!(value, WILD3 | WILD4) && player_has_color(&kept, active);
        let count = cards.len();
        let slowest = self.active().map(|index| &self.players[index]).filter(|player| player.connected);
        let ping = slowest.map(Player::lead_ping).max().unwrap_or(0);
        let starts = self.now + (ping + 200).clamp(350, 1_500);
        let interval = (1_800 / (count as i64 - 1)).clamp(40, 180);
        let resolves = starts + interval * (count as i64 - 1) + BATCH_FLIGHT_MS;
        self.seq += 1;
        self.batch = Some(Batch { id: self.seq, player: id, cards, color, starts, interval, resolves, guilty });
        self.players[index].drawn = None;
        self.stop_turn();
        self.emit(Event {
            actor: Some(id),
            value: Some(value),
            color,
            amount: Some(count),
            level: Some(count.min(8)),
            time: Some((starts, resolves)),
            ..Event::new(Show::Batch)
        });
        Ok(())
    }

    pub(super) fn resolve_batch(&mut self) -> Res<bool> {
        let now = self.now;
        let Some(batch) = self.batch.take_if(|batch| now >= batch.resolves) else { return Ok(false) };
        let index = self.player(batch.player)?;
        if self.phase != Phase::Playing || self.players[index].rank > 0 || self.current()? != index {
            return Ok(false);
        }
        let player = &mut self.players[index];
        if batch.cards.iter().any(|card| player.holds(card.id).is_none()) {
            self.set_turn_deadline()?;
            return Ok(false);
        }
        player.hand.retain(|card| !batch.cards.iter().any(|played| played.id == card.id));
        player.called_one = false;
        self.discard.extend(&batch.cards);
        self.record_nuke_cards(&batch.cards);

        let last = batch.cards[batch.cards.len() - 1];
        let value = last.value();
        self.active_color = batch.color.or(last.color()).or(self.active_color);
        self.update_one_window_for(index, value);
        let count = batch.cards.len();
        self.log(Log::Batch, &format!("{} played a batch of {count} {} cards.", self.name(index), value.name()));
        self.apply_batch(index, &last, count, batch.guilty)?;
        self.finish_if_empty(index)?;
        Ok(true)
    }

    fn apply_batch(&mut self, index: usize, card: &Card, count: usize, guilty: bool) -> Res {
        let actor = Some(self.players[index].id);
        let seat = self.players[index].seat;
        let level = count.min(8);
        let event = |kind| Event { actor, amount: Some(count), level: Some(level), ..Event::new(kind) };
        match card.value() {
            SKIP => {
                let mut skipped = seat;
                for _ in 0..count {
                    skipped = self.seat_after(skipped, 1);
                    if skipped == seat {
                        skipped = self.seat_after(skipped, 1);
                    }
                }
                self.current_seat = self.seat_after(skipped, 1);
                self.set_turn_deadline()?;
                self.log_with(Log::Skip, &format!("{count} players were skipped by the batch."), event(Show::Skip));
                Ok(())
            }
            REVERSE => {
                self.clockwise ^= count % 2 == 1;
                self.current_seat = if self.active().count() == 2 { seat } else { self.seat_after(seat, 1) };
                self.set_turn_deadline()?;
                self.log_with(Log::Reverse, &format!("Turn direction changed {count} times."), event(Show::Reverse));
                Ok(())
            }
            value => {
                if let (Some(stack), Some(amount)) = (self.stack, value.stack_amount()) {
                    return self.extend_stack(index, stack, amount * count as u32, self.active_color);
                }
                let count = count as u32;
                let played = Played { value, count, level, guilty, restarts_stack: false, winner: None };
                self.apply_played(index, card, &played)
            }
        }
    }

    // ----- Stacks -----

    fn start_stack(
        &mut self,
        index: usize,
        played: &Played,
        total: u32,
        color: Option<Color>,
        challenge: Option<Color>,
    ) -> Res {
        let offender = self.players[index].id;
        let went_out = self.go_out(index);
        let target = self.at_seat(self.seat_after(self.players[index].seat, 1))?;
        let target_id = self.players[target].id;
        if let Some(color) = challenge {
            let Played { value, guilty, .. } = *played;
            self.challenge =
                Some(Challenge { kind: value, offender, challenger: target_id, color, amount: total, guilty });
        }
        self.stack = Some(Stack {
            kind: played.value,
            target: target_id,
            total,
            color,
            challenge: challenge.map(|color| (offender, color)),
            answered: false,
            winner: played.winner.or(went_out),
        });
        self.current_seat = self.players[target].seat;
        self.set_turn_deadline()?;
        let (kind, choice) = if challenge.is_some() {
            (Log::Wild, "choose: challenge, stack, or accept")
        } else {
            (Log::Draw, "stack or draw")
        };
        let message = format!("{} must {choice} {total} cards.", self.name(target));
        self.log_with(kind, &message, Event { color: self.active_color, ..stack_event(offender, target_id, total) });
        if challenge.is_none() {
            self.settle_stack()?;
        }
        Ok(())
    }

    /// An emptied hand is out at once in Last Stand; otherwise that player wins after the penalty.
    fn go_out(&mut self, index: usize) -> Option<Id> {
        if !self.players[index].hand.is_empty() {
            return None;
        }
        if self.is_last_stand() {
            self.finish_last_stand_player(index);
            return None;
        }
        Some(self.players[index].id)
    }

    /// Hands a stack that somebody has answered to its next target.
    fn pass_stack(&mut self, stack: Stack, target: usize) -> Res {
        if stack.challenge.is_some() {
            self.challenge = None;
        }
        self.stack = Some(Stack { target: self.players[target].id, challenge: None, answered: true, ..stack });
        self.current_seat = self.players[target].seat;
        self.set_turn_deadline()
    }

    fn extend_stack(&mut self, index: usize, stack: Stack, amount: u32, color: Option<Color>) -> Res {
        let went_out = self.go_out(index);
        let target = self.at_seat(self.seat_after(self.players[index].seat, 1))?;
        let total = stack.total + amount;
        let color = if stack.kind == WILD_COLOR { color.or(stack.color) } else { None };
        self.pass_stack(Stack { total, color, winner: stack.winner.or(went_out), ..stack }, target)?;
        let message = format!("{} must stack or draw {total} cards.", self.name(target));
        let event = stack_event(self.players[index].id, self.players[target].id, total);
        self.log_with(Log::Draw, &message, event);
        self.settle_stack()?;
        Ok(())
    }

    fn deflect_stack(&mut self, index: usize, stack: Stack, card: &Card) -> Res {
        // Read before the direction flips and before a finished player leaves the seat order.
        let Some(receiver) = self.deflects_to(card, &stack) else {
            return fail("invalid_card", "That card cannot answer the pending draw penalty.");
        };
        let went_out = self.go_out(index);
        if card.value() == REVERSE {
            self.clockwise = !self.clockwise;
        }
        let target = self.player(receiver)?;
        self.pass_stack(Stack { winner: stack.winner.or(went_out), ..stack }, target)?;
        let message = format!("{} deflected {} cards to {}.", self.name(index), stack.total, self.name(target));
        self.log_with(
            Log::Draw,
            &message,
            Event { level: None, kind: Show::Deflect, ..stack_event(self.players[index].id, receiver, stack.total) },
        );
        self.settle_stack()?;
        Ok(())
    }

    /// That player has won the round, so no penalty may reach them.
    fn reaches_winner(&self, from: Id, stack: &Stack) -> bool {
        stack.winner.is_some() && self.neighbour(from, self.clockwise) == stack.winner
    }

    pub(super) fn stacks_on(&self, card: &Card, stack: &Stack) -> bool {
        self.settings.stacking && card.value() == stack.kind && !self.reaches_winner(stack.target, stack)
    }

    /// A Skip hands the penalty to the next player, a Reverse returns it.
    fn deflects_to(&self, card: &Card, stack: &Stack) -> Option<Id> {
        let fits =
            matches!(card.value(), SKIP | REVERSE) && card.color().is_some() && card.color() == self.active_color;
        if !self.settings.deflect || !fits {
            return None;
        }
        let receiver = self.neighbour(stack.target, self.clockwise == (card.value() == SKIP));
        receiver.filter(|_| receiver != stack.winner)
    }

    pub(super) fn answers_stack(&self, card: &Card, stack: &Stack) -> bool {
        self.stacks_on(card, stack) || self.deflects_to(card, stack).is_some()
    }

    pub(super) fn can_answer_stack(&self, index: usize, stack: &Stack) -> bool {
        let player = &self.players[index];
        player.rank == 0 && player.hand.iter().any(|card| self.answers_stack(card, stack))
    }

    /// Draws a stack right away when its target has no answer.
    pub(super) fn settle_stack(&mut self) -> Res<bool> {
        let Some(stack) = self.stack.filter(|stack| stack.challenge.is_none()) else { return Ok(false) };
        if self.one_call.is_some() || self.has_one_window() {
            return Ok(false);
        }
        let target = self.player(stack.target)?;
        if self.can_answer_stack(target, &stack) {
            return Ok(false);
        }
        self.draw_stack(target)?;
        Ok(true)
    }

    pub(super) fn draw_stack(&mut self, index: usize) -> Res {
        let id = self.players[index].id;
        let Some(stack) = self.stack.take_if(|stack| stack.target == id) else { return Ok(()) };
        self.current_seat = self.seat_after(self.players[index].seat, 1);
        let then = stack.winner.map_or(Then::NextTurn { offender: None, keep_one: false }, Then::Win);
        if let (WILD_COLOR, Some(color)) = (stack.kind, stack.color) {
            return self.queue_hunt(index, color, stack.total, then);
        }
        self.log(Log::Draw, &format!("{} drew {} stacked cards.", self.name(index), stack.total));
        self.queue_draw(index, stack.total, Reason::Penalty, then)
    }

    pub fn resolve_challenge(&mut self, id: Id, accept: bool, automated: bool) -> Res {
        self.ensure_playing()?;
        self.ensure_no_one_claim()?;
        self.ensure_nothing_moves()?;
        self.ensure_not_paused()?;
        let Some(challenge) = &self.challenge else {
            return fail("no_challenge", "There is no Wild Draw Four to challenge.");
        };
        if challenge.challenger != id {
            return fail("not_challenger", "Only the affected player can resolve this challenge.");
        }
        let Challenge { offender: offender_id, amount, guilty, .. } = *challenge;
        self.ensure_no_one_window()?;
        let offender = self.player(offender_id)?;
        let challenger = self.player(id)?;
        if !automated {
            self.players[challenger].ensure_interactive()?;
        }
        self.challenge = None;
        let is_same =
            |stack: &mut Stack| stack.target == id && stack.challenge.is_some_and(|(from, _)| from == offender_id);
        let stacked = self.stack.take_if(is_same);

        let seat = self.players[challenger].seat;
        self.current_seat = if accept && guilty { seat } else { self.seat_after(seat, 1) };
        let name = self.name(challenger);
        let (drawer, count, message) = match (accept, guilty) {
            (false, _) => {
                let total = stacked.map_or(amount, |stack| stack.total);
                let words = if total == 4 { "four".to_owned() } else { total.to_string() };
                (challenger, total, format!("{name} took {words} cards."))
            }
            (true, true) => (offender, amount, format!("{name} won the challenge.")),
            (true, false) => {
                (challenger, amount + 2, format!("{name} lost the challenge and drew {} cards.", amount + 2))
            }
        };
        self.log_with(Log::Challenge, &message, Event::new(Show::Challenge));
        self.queue_draw(
            drawer,
            count,
            Reason::Challenge,
            Then::NextTurn { offender: Some(offender_id), keep_one: true },
        )
    }

    // ----- Drawing instead of playing -----

    pub fn draw_card(&mut self, id: Id, automated: bool) -> Res {
        self.ensure_turn_actions()?;
        self.ensure_no_challenge()?;
        let index = self.current()?;
        if self.players[index].id != id {
            return fail("not_your_turn", "It is not your turn.");
        }
        if !automated {
            self.players[index].ensure_interactive()?;
        }
        if self.players[index].drawn.is_some() {
            return fail("already_drew", "You already drew a card this turn.");
        }
        self.ensure_no_one_window()?;
        if self.stack.is_some() {
            return self.draw_stack(index);
        }
        self.players[index].called_one = false;
        self.log(Log::Draw, &format!("{} drew one card.", self.name(index)));
        self.queue_turn_draw(index, automated)
    }

    pub fn play_drawn(&mut self, id: Id, play: bool, color: Option<Color>) -> Res {
        self.ensure_turn_actions()?;
        self.ensure_no_challenge()?;
        let index = self.current()?;
        if self.players[index].id != id {
            return fail("not_your_turn", "It is not your turn.");
        }
        self.players[index].ensure_interactive()?;
        let drawn = self.players[index].drawn;
        if drawn.is_none() {
            return fail("no_drawn_card", "There is no drawn card to resolve.");
        }
        if play {
            return self.play(id, drawn, color, false);
        }
        self.ensure_no_one_window()?;
        self.pass_drawn(index, "passed after drawing")
    }

    pub(super) fn pass_drawn(&mut self, index: usize, how: &str) -> Res {
        self.players[index].drawn = None;
        self.log(Log::Draw, &format!("{} {how}.", self.name(index)));
        self.advance_turn(0)
    }

    // ----- Flipping the deck -----

    pub(super) fn schedule_flip(&mut self, index: usize, count: u32, opening: bool) -> Res {
        if self.settings.mode != Mode::Flip || count == 0 {
            return self.advance_turn(0);
        }
        let from = self.flip_side.unwrap_or(Side::Light);
        let starts = self.now + self.sync_lead(350, 180, Player::is_available);
        let times: Vec<i64> = (0..i64::from(count)).map(|step| starts + step * FLIP_STEP_MS).collect();
        let resolves = starts + i64::from(count - 1) * FLIP_STEP_MS + FLIP_SETTLE_MS;
        let player = self.players[index].id;
        self.flip_seq += 1;
        self.flipping = Some(Flipping {
            id: self.flip_seq,
            player,
            from,
            to: if count.is_multiple_of(2) { from } else { from.other() },
            times,
            resolves,
            opening,
        });
        self.stop_turn();
        self.emit(Event {
            actor: Some(player),
            amount: Some(count as usize),
            level: Some(count.min(8) as usize),
            time: Some((starts, resolves)),
            ..Event::new(Show::Flip)
        });
        let plural = if count == 1 { "" } else { "s" };
        self.log(Log::Play, &format!("{} flipped the deck {count} time{plural}.", self.name(index)));
        Ok(())
    }

    pub(super) fn resolve_flip(&mut self) -> Res<bool> {
        let now = self.now;
        let Some(flip) = self.flipping.take_if(|flip| now >= flip.resolves) else { return Ok(false) };
        self.flip_side = Some(flip.to);
        let hands = self.players.iter_mut().flat_map(|player| &mut player.hand);
        for card in self.draw_pile.iter_mut().chain(&mut self.discard).chain(hands) {
            card.turn_to(flip.to);
        }
        let color = self.discard.last().and_then(Card::color);
        self.active_color = color.or(self.active_color);
        if self.phase != Phase::Playing {
            return Ok(true);
        }
        let Some(index) = self.find(flip.player).filter(|_| !flip.opening) else {
            self.set_turn_deadline()?;
            return Ok(true);
        };
        self.update_one_window(index);
        if self.players[index].hand.is_empty() {
            self.finish_player(index)?;
        } else {
            self.advance_turn(0)?;
        }
        Ok(true)
    }
}

fn player_has_color(hand: &[Card], color: Color) -> bool {
    hand.iter().any(|card| card.color() == Some(color))
}

fn stack_event(actor: Id, target: Id, total: u32) -> Event {
    Event {
        actor: Some(actor),
        targets: Some(vec![target]),
        amount: Some(total as usize),
        level: Some(total.div_ceil(2).clamp(1, 8) as usize),
        ..Event::new(Show::Stack)
    }
}
