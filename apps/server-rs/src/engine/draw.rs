//! Drawing cards one after another, so that every client can animate each of them.

use super::*;

const GAP_MS: i64 = 40;
const SETTLE_MS: i64 = 700;
const HUNT_LIMIT: u32 = 600;

impl Game {
    fn draw_lead(&self) -> i64 {
        self.sync_lead(GAP_MS, 80, |player| player.connected)
    }

    pub(super) fn queue_turn_draw(&mut self, index: usize, automated: bool) -> Res {
        let reason = if automated { Reason::Autoplay } else { Reason::Turn };
        self.queue_draw(index, 1, reason, Then::Turn { automated })
    }

    pub(super) fn queue_draw(&mut self, index: usize, count: u32, reason: Reason, then: Then) -> Res {
        if !matches!(then, Then::Turn { .. }) && (self.players[index].rank > 0 || count == 0) {
            return self.continue_after_draw(then, index);
        }
        self.start_draw(Draw { total: Some(count), ..self.new_draw(index, reason, then) })
    }

    pub(super) fn queue_hunt(&mut self, index: usize, color: Color, required: u32, then: Then) -> Res {
        let player = &self.players[index];
        let automatic = player.is_bot || !player.connected || player.away;
        self.start_draw(Draw {
            mode: if automatic { DrawMode::Auto } else { DrawMode::Choice },
            color: Some(color),
            required: Some(required),
            deadline: Some(self.turn_ends_at()),
            ..self.new_draw(index, Reason::ColorHunt, then)
        })
    }

    fn new_draw(&self, index: usize, reason: Reason, then: Then) -> Draw {
        Draw {
            player: self.players[index].id,
            reason,
            mode: DrawMode::Auto,
            drawn: 0,
            total: None,
            color: None,
            required: None,
            matches: 0,
            revealed: Vec::new(),
            deadline: None,
            settles: None,
            reveal: None,
            then,
        }
    }

    fn start_draw(&mut self, draw: Draw) -> Res {
        if self.draw.is_some() {
            return fail("draw_in_progress", "A draw reveal is already in progress.");
        }
        if let Then::NextTurn { offender: Some(offender), .. } = draw.then {
            self.close_one_window(offender);
        }
        self.stop_turn();
        let amount = draw.total.or(draw.required).unwrap_or(1);
        let starts = self.now + self.draw_lead();
        let event = Event {
            targets: Some(vec![draw.player]),
            amount: Some(amount as usize),
            level: Some(amount.clamp(1, 8) as usize),
            color: draw.color,
            time: Some((starts, starts + i64::from(amount.max(1)) * (REVEAL_MS + GAP_MS) + SETTLE_MS)),
            ..Event::new(if draw.reason == Reason::Turn { Show::Draw } else { Show::Penalty })
        };
        let automatic = draw.mode == DrawMode::Auto;
        self.draw = Some(draw);
        self.emit(event);
        if automatic {
            self.reveal_next();
        }
        Ok(())
    }

    fn reveal_next(&mut self) {
        let lead = self.draw_lead();
        let Some(draw) = self.draw.as_ref().filter(|draw| draw.reveal.is_none() && draw.settles.is_none()) else {
            return;
        };
        let index = draw.drawn + 1;
        let starts = self.now + if index == 1 { lead } else { GAP_MS };
        let card = self.take_card();
        self.draw_seq += 1;
        let reveal = Reveal { id: self.draw_seq, index, starts, card };
        if let Some(draw) = &mut self.draw {
            draw.reveal = Some(reveal);
        }
    }

    fn hunt_of(&mut self, id: Id, mode: DrawMode) -> Option<&mut Draw> {
        self.draw.as_mut().filter(|draw| draw.reason == Reason::ColorHunt && draw.player == id && draw.mode == mode)
    }

    pub fn choose_hunt(&mut self, id: Id, automatic: bool) -> Res {
        self.ensure_playing()?;
        if self.hunt_of(id, DrawMode::Choice).is_none() {
            return fail("color_draw_unavailable", "There is no Wild Draw Color choice for this player.");
        }
        let index = self.player(id)?;
        self.players[index].ensure_interactive()?;
        if let Some(draw) = &mut self.draw {
            draw.mode = if automatic { DrawMode::Auto } else { DrawMode::Manual };
        }
        if automatic {
            self.reveal_next();
        }
        Ok(())
    }

    pub fn draw_hunt_card(&mut self, id: Id) -> Res {
        self.ensure_playing()?;
        if self.hunt_of(id, DrawMode::Manual).is_none_or(|draw| draw.reveal.is_some() || draw.settles.is_some()) {
            return fail("color_draw_unavailable", "Manual Wild Draw Color is not ready.");
        }
        let index = self.player(id)?;
        self.players[index].ensure_interactive()?;
        self.reveal_next();
        Ok(())
    }

    fn settle_draw(&mut self) {
        let settles = Some(self.now + SETTLE_MS);
        if let Some(draw) = self.draw.as_mut().filter(|draw| draw.settles.is_none()) {
            draw.settles = settles;
            draw.reveal = None;
        }
    }

    pub(super) fn resolve_draw(&mut self) -> Res<bool> {
        let Some(draw) = &mut self.draw else { return Ok(false) };
        if self.phase != Phase::Playing {
            // The round ended during the draw; its continuation must not run into the round end.
            self.draw = None;
            return Ok(true);
        }
        let now = self.now;
        if let Some(settles) = draw.settles {
            if now < settles {
                return Ok(false);
            }
            self.finish_draw()?;
            return Ok(true);
        }
        let drawer = draw.player;
        let index = self.players.iter().position(|player| player.id == drawer);
        if index.is_some_and(|index| self.players[index].rank > 0) {
            // The drawer busted out: a card on its way goes back under the draw pile.
            if let Some(reveal) = draw.reveal.take() {
                self.draw_pile.insert(0, reveal.card);
            }
            self.settle_draw();
            return Ok(true);
        }
        let Some(index) = index else { return fail("player_not_found", "Player was not found.") };
        let player = &mut self.players[index];

        let Some(reveal) = draw.reveal.take_if(|reveal| now >= reveal.starts + REVEAL_MS) else {
            let is_absent = !player.connected || player.away;
            let is_late = draw.deadline.is_some_and(|deadline| now >= deadline);
            if draw.reveal.is_some() || (draw.mode != DrawMode::Auto && !is_absent && !is_late) {
                return Ok(false);
            }
            draw.mode = DrawMode::Auto;
            self.reveal_next();
            return Ok(true);
        };

        player.hand.push(reveal.card);
        draw.revealed.push(reveal.card);
        draw.drawn += 1;
        if draw.color.is_some() && reveal.card.color() == draw.color {
            draw.matches += 1;
        }
        if matches!(draw.reason, Reason::Turn | Reason::Autoplay) {
            player.drawn = Some(reveal.card.id);
        }
        let is_complete = match (draw.total, draw.required) {
            (Some(total), _) => draw.drawn >= total,
            (None, required) => draw.matches >= required.unwrap_or(1) || draw.drawn >= HUNT_LIMIT,
        };
        let automatic = draw.mode == DrawMode::Auto;
        self.sync_hand(index);
        self.check_eliminations()?;
        if is_complete {
            self.settle_draw();
        } else if automatic {
            self.reveal_next();
        }
        Ok(true)
    }

    fn finish_draw(&mut self) -> Res {
        let Some(draw) = self.draw.as_ref() else { return Ok(()) };
        let (then, index) = (draw.then, self.player(draw.player)?);
        if let (Some(color), Some(required)) = (draw.color, draw.required) {
            let plural = if required == 1 { "" } else { "s" };
            let (name, drawn, color) = (self.name(index), draw.drawn, color.name());
            let message = format!("{name} drew {drawn} cards to find {required} {color} card{plural}.");
            self.log(Log::Draw, &message);
        }
        self.draw = None;
        self.continue_after_draw(then, index)
    }

    fn continue_after_draw(&mut self, then: Then, index: usize) -> Res {
        match then {
            Then::Win(winner) => {
                let winner = self.player(winner)?;
                self.finish_player(winner)
            }
            Then::FinishChaos { actor } => {
                let actor = self.player(actor)?;
                self.finish_chaos(actor)
            }
            Then::Turn { automated } => {
                let player = &self.players[index];
                let Some(card) = player.drawn.and_then(|drawn| player.holds(drawn)).copied() else {
                    return self.advance_turn(0);
                };
                if automated {
                    self.auto_pending = Some(self.now);
                } else if !self.is_playable_now(&card)? {
                    self.players[index].drawn = None;
                    return self.advance_turn(0);
                }
                self.set_turn_deadline()
            }
            Then::NextTurn { offender, keep_one } => {
                if let Some(offender) = offender {
                    let offender = self.player(offender)?;
                    if self.players[offender].hand.is_empty() {
                        return self.finish_player(offender);
                    }
                    if keep_one {
                        self.sync_hand(offender);
                    } else {
                        self.update_one_window(offender);
                    }
                }
                if !self.complete_last_stand() && self.phase == Phase::Playing {
                    self.set_turn_deadline()?;
                }
                Ok(())
            }
        }
    }
}
