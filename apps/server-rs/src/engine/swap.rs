//! The 7-0 rule: a 7 trades two whole hands, a 0 passes every hand one seat along.

use super::*;

const MOVE_MS: i64 = 1_400;

impl Game {
    fn swap_targets(&self, actor: usize) -> Vec<usize> {
        self.active().filter(|index| *index != actor && !self.players[*index].hand.is_empty()).collect()
    }

    pub(super) fn swaps_hands(&self, actor: usize, value: Val) -> bool {
        self.settings.mode == Mode::ZeroSeven
            && matches!(value, Val::Num(0 | 7))
            && !self.players[actor].hand.is_empty()
            && !self.swap_targets(actor).is_empty()
    }

    pub(super) fn start_swap(&mut self, actor: usize, value: Val) -> Res<bool> {
        if !self.swaps_hands(actor, value) {
            return Ok(false);
        }
        self.seq += 1;
        let id = self.seq;
        self.current_seat = self.players[actor].seat;
        if value == Val::Num(0) {
            self.move_hands(id, actor, None);
            return Ok(true);
        }
        let targets = self.swap_targets(actor);
        if targets.len() == 1 || !self.players[actor].is_available() {
            let target = self.next_opponent_with_cards(actor)?;
            self.move_hands(id, actor, target);
            return Ok(true);
        }
        let resolves = self.now + self.players[actor].choice_ms();
        self.swap = Some(HandSwap {
            id,
            rotate: false,
            moving: false,
            actor: self.players[actor].id,
            target: None,
            eligible: Some(targets.into_iter().map(|index| self.players[index].id).collect()),
            starts: self.now,
            resolves,
        });
        self.turn_deadline = Some(resolves);
        self.auto_pending = None;
        Ok(true)
    }

    fn move_hands(&mut self, id: u32, actor: usize, target: Option<usize>) {
        let (starts, resolves) = (self.now, self.now + MOVE_MS);
        let actor = self.players[actor].id;
        let target = target.map(|index| self.players[index].id);
        self.swap = Some(HandSwap {
            id,
            rotate: target.is_none(),
            moving: true,
            actor,
            target,
            eligible: None,
            starts,
            resolves,
        });
        self.stop_turn();
        self.emit(Event {
            actor: Some(actor),
            targets: Some(target.map_or_else(|| self.active_ids(), |target| vec![target])),
            time: Some((starts, resolves)),
            ..Event::new(if target.is_some() { Show::HandSwap } else { Show::HandRotate })
        });
    }

    pub fn choose_swap_target(&mut self, id: Id, target: Id) -> Res {
        self.ensure_playing()?;
        self.ensure_not_paused()?;
        let Some(swap) = self.swap.as_ref().filter(|swap| !swap.moving) else {
            return fail("no_hand_swap_choice", "There is no hand swap to choose.");
        };
        if swap.actor != id {
            return fail("not_hand_swap_chooser", "Only the player who played the 7 can choose.");
        }
        let actor = self.player(id)?;
        self.players[actor].ensure_interactive()?;
        let is_eligible = swap.eligible.as_ref().is_some_and(|ids| ids.contains(&target));
        let swap_id = swap.id;
        match self.swap_targets(actor).into_iter().find(|index| self.players[*index].id == target) {
            Some(index) if is_eligible => self.move_hands(swap_id, actor, Some(index)),
            _ => return fail("invalid_hand_swap_target", "Choose another player who has cards."),
        }
        Ok(())
    }

    pub(super) fn resolve_swap(&mut self) -> Res<bool> {
        // An actor who drops out keeps the rest of the time, so a page reload does not lose the choice.
        let Some(swap) = self.swap.as_ref().filter(|swap| self.now >= swap.resolves) else { return Ok(false) };
        if self.phase != Phase::Playing || self.paused {
            return Ok(false);
        }
        let (id, moving, target) = (swap.id, swap.moving, swap.target);
        let actor = self.player(swap.actor)?;
        if !moving {
            match self.next_opponent_with_cards(actor)? {
                Some(target) => self.move_hands(id, actor, Some(target)),
                None => self.finish_swap(actor)?,
            }
            return Ok(true);
        }

        // Who receives whose hand.
        let mut moves: Vec<(usize, usize)> = Vec::new();
        if let Some(target) = target {
            let target = self.player(target)?;
            moves.extend([(actor, target), (target, actor)]);
            let message = format!("{} swapped hands with {}.", self.name(actor), self.name(target));
            self.log(Log::Play, &message);
        } else {
            for giver in self.active() {
                moves.push((self.at_seat(self.seat_after(self.players[giver].seat, 1))?, giver));
            }
            self.log(Log::Play, "Every hand moved one seat.");
        }

        let mut hands: Vec<Vec<Card>> =
            self.players.iter_mut().map(|player| std::mem::take(&mut player.hand)).collect();
        for player in &mut self.players {
            player.drawn = None;
        }
        for (receiver, giver) in &moves {
            self.players[*receiver].hand = std::mem::take(&mut hands[*giver]);
        }
        for (player, hand) in self.players.iter_mut().zip(hands) {
            if player.hand.is_empty() {
                player.hand = hand;
            }
        }
        self.sync_hands();
        // Nobody can be caught for a last card they were handed; only the actor still has to call it.
        for (receiver, _) in moves {
            let player = &mut self.players[receiver];
            if player.hand.len() == 1 {
                player.called_one = self.settings.call;
            }
        }
        self.finish_swap(actor)?;
        Ok(true)
    }

    fn finish_swap(&mut self, actor: usize) -> Res {
        self.swap = None;
        self.update_one_window(actor);
        self.current_seat = self.players[actor].seat;
        self.advance_turn(0)
    }

    /// The 7 or 0 is already on the pile, so a lost swap ends the actor's turn instead of restarting it.
    pub(super) fn settle_swap_after_kick(&mut self, actor: usize) -> Res {
        if self.swap.as_ref().is_some_and(|swap| swap.moving) {
            return Ok(());
        }
        let targets = self.swap_targets(actor);
        match (self.swap.as_ref().map(|swap| swap.id), targets.as_slice()) {
            (None, _) | (_, []) => self.finish_swap(actor),
            (Some(id), [target]) => {
                self.move_hands(id, actor, Some(*target));
                Ok(())
            }
            _ => Ok(()),
        }
    }
}
