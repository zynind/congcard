//! Going out, busting, and the end of a round.

use super::*;
use crate::cards::{Points, points};

const HAND_LIMIT: usize = 25;
const BUST_MS: i64 = 4_800;

impl Game {
    pub(super) fn clear_pending(&mut self) {
        self.challenge = None;
        self.stack = None;
        self.batch = None;
        self.chaos = None;
        self.swap = None;
        self.draw = None;
        self.flipping = None;
        self.one_window = None;
        self.one_call = None;
        self.one_catch = None;
        self.paused = false;
    }

    /// Only a hand of one card keeps its One state.
    pub(super) fn sync_hand(&mut self, index: usize) {
        let player = &mut self.players[index];
        if player.hand.len() != 1 {
            player.called_one = false;
            let id = player.id;
            self.close_one_window(id);
        }
    }

    pub(super) fn sync_hands(&mut self) {
        for index in 0..self.players.len() {
            self.sync_hand(index);
        }
    }

    pub(super) fn finish_player(&mut self, winner: usize) -> Res {
        if !self.is_last_stand() {
            self.complete_round(winner);
            return Ok(());
        }
        self.finish_last_stand_player(winner);
        // The effect of the last card may have stopped the clock, and the next player needs it again.
        if !self.complete_last_stand() && !self.sync_pause()?.0 && self.turn_deadline.is_none() {
            self.set_turn_deadline()?;
        }
        Ok(())
    }

    fn place(&mut self, index: usize, is_loser: bool) -> u32 {
        let rank = self.placements.len() as u32 + 1;
        let player = &mut self.players[index];
        player.rank = rank;
        player.called_one = false;
        let id = player.id;
        self.close_one_window(id);
        self.placements.push(Placement { player: id, rank, finished: self.now, is_loser });
        rank
    }

    pub(super) fn finish_last_stand_player(&mut self, index: usize) {
        if self.players[index].rank > 0 {
            return;
        }
        let rank = self.place(index, false);
        self.players[index].drawn = None;
        self.round_winner = self.round_winner.or(Some(self.players[index].id));
        self.log(Log::Round, &format!("{} finished in place {rank}.", self.name(index)));
    }

    /// Ends a Last Stand round once at most one player is left.
    pub(super) fn complete_last_stand(&mut self) -> bool {
        let waits = self.challenge.is_some() || self.stack.is_some() || self.flipping.is_some();
        if !self.is_last_stand() || self.phase != Phase::Playing || waits || self.active().count() > 1 {
            return false;
        }
        let loser = self.last_active();
        if let Some(loser) = loser {
            self.place(loser, true);
            self.log(Log::Round, &format!("{} finished last in Last Stand.", self.name(loser)));
        }
        self.phase = Phase::RoundEnd;
        if self.round_winner.is_some() {
            self.emit(Event {
                actor: self.round_winner,
                targets: Some(loser.map(|loser| self.players[loser].id).into_iter().collect()),
                ..Event::new(Show::RoundEnd)
            });
        }
        self.turn_deadline = None;
        self.clear_pending();
        true
    }

    fn score_hand(&self, index: usize) -> HandScore {
        let player = &self.players[index];
        let mut score = HandScore { player: player.id, cards: player.hand.len(), numbers: 0, actions: 0, wilds: 0 };
        for card in &player.hand {
            match points(self.settings.mode, card.value()) {
                Points::Number(value) => score.numbers += value,
                Points::Action(value) => score.actions += value,
                Points::Wild(value) => score.wilds += value,
            }
        }
        score
    }

    pub(super) fn complete_round(&mut self, winner: usize) {
        // An effect and the play that caused it can both notice the empty hand; points count once.
        if matches!(self.phase, Phase::RoundEnd | Phase::GameEnd) {
            return;
        }
        let winner_id = self.players[winner].id;
        let team = self.players[winner].team.filter(|_| self.settings.teams);
        let wins = |index: &usize| *index == winner || (team.is_some() && self.players[*index].team == team);
        let (winners, losers): (Vec<usize>, Vec<usize>) = (0..self.players.len()).partition(wins);
        let hands: Vec<HandScore> = losers.iter().map(|index| self.score_hand(*index)).collect();
        let total = hands.iter().map(|hand| hand.numbers + hand.actions + hand.wilds).sum();

        let mut is_game_end = false;
        for index in winners {
            self.players[index].score += total;
            is_game_end |= self.settings.target == Target::Points && self.players[index].score >= 500;
        }
        self.phase = if is_game_end { Phase::GameEnd } else { Phase::RoundEnd };
        self.round_winner = Some(winner_id);
        if is_game_end {
            self.game_winner = Some(winner_id);
        }
        self.turn_deadline = None;
        self.clear_pending();
        let message = format!("{} won the round with {total} points.", self.name(winner));
        self.log_with(
            Log::Round,
            &message,
            Event {
                actor: Some(winner_id),
                targets: Some(hands.iter().map(|hand| hand.player).collect()),
                amount: Some(total as usize),
                ..Event::new(Show::RoundEnd)
            },
        );
        self.round_score = Some(RoundScore { winner: winner_id, team, total, is_game_end, players: hands });
    }

    /// Knocks out everybody who holds too many cards in Chaos. Returns whether that ended the round.
    pub(super) fn check_eliminations(&mut self) -> Res<bool> {
        if self.settings.mode != Mode::Chaos || self.phase != Phase::Playing {
            return Ok(false);
        }
        let mut changed = false;
        for index in 0..self.players.len() {
            let player = &mut self.players[index];
            let count = player.hand.len();
            if player.rank > 0 || count <= HAND_LIMIT {
                continue;
            }
            // Under the pile: a new top card would not match the active color, or the open one after a special.
            self.discard.splice(0..0, player.hand.drain(..));
            player.drawn = None;
            player.busted = true;
            let id = player.id;
            self.emit(Event {
                targets: Some(vec![id]),
                amount: Some(count),
                time: Some((self.now, self.now + BUST_MS)),
                ..Event::new(Show::ChaosBust)
            });
            self.place(index, true);
            self.log(Log::Round, &format!("{} busted out with {count} cards.", self.name(index)));
            changed = true;
        }
        if !changed {
            return Ok(false);
        }

        let remaining: Vec<usize> = (0..self.players.len()).filter(|index| self.players[*index].rank == 0).collect();
        match remaining.as_slice() {
            [winner] => self.complete_round(*winner),
            [] => {
                let last_out = (0..self.players.len()).max_by_key(|index| self.players[*index].rank);
                self.complete_round(last_out.unwrap_or(0));
            }
            _ => {
                let current = self.at_seat(self.current_seat)?;
                if self.players[current].rank > 0 {
                    self.current_seat = self.seat_after(self.current_seat, 1);
                }
                return Ok(false);
            }
        }
        Ok(true)
    }
}
