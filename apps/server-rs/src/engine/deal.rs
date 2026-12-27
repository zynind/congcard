//! From a shuffled deck to the opening card.

use super::*;
use crate::rng;

pub const INACTIVITY_MS: i64 = 30_000;
pub const FLIGHT_MS: i64 = 360;
const OPENING_MS: i64 = 900;

impl Game {
    fn dealing(&mut self) -> Res<&mut Deal> {
        match &mut self.deal {
            Some(deal) if self.phase == Phase::Dealing => Ok(deal),
            _ => fail("not_dealing", "The round is not currently being dealt."),
        }
    }

    fn ensure_dealer(&mut self, id: Id) -> Res<&mut Deal> {
        self.dealing()?;
        self.sync_dealer();
        if self.dealing()?.dealer != Some(id) {
            return fail("not_dealer", "Only the assigned dealer can do that.");
        }
        let dealer = self.player(id)?;
        self.players[dealer].ensure_interactive()?;
        self.dealing()
    }

    pub(super) fn next_dealer(&self) -> Option<usize> {
        let able = (0..self.players.len()).filter(|index| self.players[*index].can_deal());
        able.clone().find(|index| self.players[*index].is_host).or_else(|| able.clone().next())
    }

    /// Hands the deck on when the dealer has left. Returns whether the dealer changed.
    pub(super) fn sync_dealer(&mut self) -> bool {
        let Some(deal) = self.deal.as_ref().filter(|_| self.phase == Phase::Dealing && self.is_last_stand()) else {
            return false;
        };
        if deal.dealer.and_then(|id| self.find(id)).is_some_and(|index| self.players[index].can_deal()) {
            return false;
        }
        let next = self.next_dealer();
        let next_id = next.map(|index| self.players[index].id);
        if next_id == deal.dealer {
            return false;
        }
        let deadline = next.map(|_| self.now + INACTIVITY_MS);
        if let Some(deal) = &mut self.deal {
            deal.dealer = next_id;
            if deal.event.is_none() {
                deal.deadline = deadline;
            }
        }
        if let Some(index) = next {
            self.log(Log::Deal, &format!("{} is now the dealer.", self.name(index)));
        }
        true
    }

    fn deal_lead(&self) -> i64 {
        self.sync_lead(200, 100, Player::is_available)
    }

    fn set_deal_event(&mut self, kind: DealKind, starts: i64, resolves: i64) -> Res {
        self.deal_seq += 1;
        let event = DealEvent { id: self.deal_seq, kind, starts, resolves };
        let deal = self.dealing()?;
        deal.event = Some(event);
        deal.deadline = None;
        Ok(())
    }

    pub fn reshuffle_deck(&mut self, id: Id) -> Res {
        let deal = self.ensure_dealer(id)?;
        let ready = deal.stage == Stage::ShuffleChoice && deal.event.is_none();
        if !ready || self.players.iter().any(|player| !player.hand.is_empty()) {
            return fail("shuffle_unavailable", "The deck can only be reshuffled before dealing starts.");
        }
        let starts = self.now + self.deal_lead();
        let resolves = starts + SHUFFLE_MS;
        self.set_deal_event(DealKind::Shuffle { player: id }, starts, resolves)?;
        self.emit(Event { actor: Some(id), time: Some((starts, resolves)), ..Event::new(Show::Shuffle) });
        Ok(())
    }

    pub fn begin_deal(&mut self, id: Id) -> Res {
        let deadline = Some(self.now + INACTIVITY_MS);
        let deal = self.ensure_dealer(id)?;
        if deal.stage != Stage::ShuffleChoice || deal.event.is_some() {
            return fail("deal_unavailable", "Manual dealing cannot begin right now.");
        }
        deal.stage = Stage::Manual;
        deal.deadline = deadline;
        let dealer = self.player(id)?;
        self.log(Log::Deal, &format!("{} began dealing.", self.name(dealer)));
        Ok(())
    }

    pub fn deal_card(&mut self, id: Id, target: Id) -> Res {
        let deal = self.ensure_dealer(id)?;
        if deal.stage != Stage::Manual || deal.event.is_some() {
            return fail("deal_unavailable", "Wait for the current card to land.");
        }
        let hand_size = deal.hand_size;
        let index = self.player(target)?;
        if self.players[index].hand.len() >= hand_size {
            return fail("hand_ready", "That player already has enough cards.");
        }
        self.schedule_cards(vec![target], false)
    }

    pub fn auto_deal(&mut self, id: Id) -> Res {
        let deal = self.ensure_dealer(id)?;
        if deal.event.is_some() {
            return fail("deal_unavailable", "Wait for the current setup animation to finish.");
        }
        if deal.stage != Stage::Manual {
            return fail("deal_unavailable", "Choose Deal Cards before using Auto Deal.");
        }
        self.schedule_auto_deal()
    }

    pub(super) fn schedule_auto_deal(&mut self) -> Res {
        let deal = self.dealing()?;
        if deal.event.is_some() {
            return Ok(());
        }
        let (first, hand_size) = (deal.first, deal.hand_size);
        let starter = self.find(first).unwrap_or(0);
        let (before, after) = self.players.split_at(starter);
        let mut targets = Vec::new();
        for dealt in 0..hand_size {
            let short = after.iter().chain(before).filter(|player| player.hand.len() + dealt < hand_size);
            targets.extend(short.map(|player| player.id));
        }
        if targets.is_empty() {
            return self.schedule_opening();
        }
        self.dealing()?.stage = Stage::Auto;
        self.schedule_cards(targets, true)
    }

    fn schedule_cards(&mut self, targets: Vec<Id>, adaptive: bool) -> Res {
        let count = targets.len() as i64;
        let cards = (0..count).map(|_| self.take_card()).collect();
        let starts = self.now + self.deal_lead();
        let duration = (count * 100).clamp(3_000, 6_000);
        let interval = if adaptive && count > 1 { ((duration * 2 + count) / (count * 2)).max(50) } else { 0 };
        let resolves = starts + (count - 1) * interval + FLIGHT_MS;
        let mut receivers: Vec<Id> = Vec::new();
        for id in &targets {
            if !receivers.contains(id) {
                receivers.push(*id);
            }
        }
        self.set_deal_event(DealKind::Cards { targets, cards, landed: 0, interval }, starts, resolves)?;
        self.emit(Event {
            targets: Some(receivers),
            amount: Some(count as usize),
            time: Some((starts, resolves)),
            ..Event::new(Show::Deal)
        });
        Ok(())
    }

    fn schedule_opening(&mut self) -> Res {
        let is_safe = |card: &Card| card.color().is_some() && card.value() != THROWUP;
        let card = match self.draw_pile.iter().rposition(is_safe) {
            Some(index) => self.draw_pile.remove(index),
            None => self.take_card(),
        };
        self.dealing()?.stage = Stage::Opening;
        let starts = self.now + self.deal_lead();
        let resolves = starts + OPENING_MS;
        self.set_deal_event(DealKind::Opening { card }, starts, resolves)?;
        self.emit(Event {
            value: Some(card.value()),
            color: card.color(),
            time: Some((starts, resolves)),
            ..Event::new(Show::CardPlayed)
        });
        Ok(())
    }

    fn count_ready(&mut self) {
        if let Some(deal) = &mut self.deal {
            deal.ready = self.players.iter().filter(|player| player.hand.len() >= deal.hand_size).count();
        }
    }

    pub(super) fn resolve_deal(&mut self) -> Res<bool> {
        let dealer_changed = self.sync_dealer();
        let now = self.now;
        let Some(deal) = &mut self.deal else { return Ok(false) };
        let hand_size = deal.hand_size;
        let Some(event) = &mut deal.event else {
            if deal.deadline.is_some_and(|deadline| now >= deadline) {
                self.schedule_auto_deal()?;
                return Ok(true);
            }
            return Ok(dealer_changed);
        };
        let is_over = now >= event.resolves;

        match &mut event.kind {
            DealKind::Shuffle { player } if is_over => {
                let player = *player;
                deal.event = None;
                deal.deadline = Some(now + INACTIVITY_MS);
                rng::shuffle(&mut self.draw_pile);
                let player = self.player(player)?;
                self.log(Log::Deal, &format!("{} reshuffled the deck.", self.name(player)));
                Ok(true)
            }
            DealKind::Cards { targets, cards, landed, interval } => {
                let before = *landed;
                while *landed < cards.len() && now >= event.starts + *landed as i64 * *interval + FLIGHT_MS {
                    let target = targets[*landed];
                    if let Some(player) = self.players.iter_mut().find(|player| player.id == target) {
                        player.hand.push(cards[*landed]);
                        player.ready = player.hand.len() >= hand_size;
                    }
                    *landed += 1;
                }
                let changed = dealer_changed || *landed > before;
                if *landed < cards.len() || !is_over {
                    self.count_ready();
                    return Ok(changed);
                }
                deal.event = None;
                self.count_ready();
                match &mut self.deal {
                    Some(deal) if deal.ready == deal.total => self.schedule_opening()?,
                    Some(deal) if deal.stage == Stage::Auto => self.schedule_auto_deal()?,
                    Some(deal) => deal.deadline = Some(now + INACTIVITY_MS),
                    None => {}
                }
                Ok(true)
            }
            DealKind::Opening { card } if is_over => {
                let card = *card;
                self.open_round(card)?;
                Ok(true)
            }
            _ => Ok(dealer_changed),
        }
    }

    fn open_round(&mut self, card: Card) -> Res {
        self.discard.push(card);
        self.active_color = Some(card.color().unwrap_or_else(|| self.random_color()));
        let first = self.deal.take().and_then(|deal| self.find(deal.first)).unwrap_or(0);
        self.current_seat = self.players[first].seat;
        self.phase = Phase::Playing;
        match card.value() {
            SKIP => self.current_seat = self.seat_after(self.current_seat, 1),
            REVERSE => {
                self.clockwise = false;
                if self.players.len() == 2 {
                    self.current_seat = self.seat_after(self.current_seat, 1);
                }
            }
            DRAW1 | DRAW2 | DRAW5 => {
                let target = self.at_seat(self.current_seat)?;
                self.current_seat = self.seat_after(self.current_seat, 1);
                let amount = card.value().stack_amount().unwrap_or(0);
                self.queue_draw(target, amount, Reason::Opening, Then::NextTurn { offender: None, keep_one: false })?;
            }
            FLIP => {
                let player = self.current()?;
                self.schedule_flip(player, 1, true)?;
            }
            _ => {}
        }
        if self.draw.is_none() && self.flipping.is_none() {
            self.set_turn_deadline()?;
        }
        self.log(Log::Round, &format!("Round {} started.", self.round));
        Ok(())
    }

    // ----- The piles -----

    /// The next card. An empty pile is refilled from the discards, or from a new box if there are none.
    pub(super) fn take_card(&mut self) -> Card {
        if self.draw_pile.is_empty() && self.discard.len() > 1 {
            let top = self.discard.split_off(self.discard.len() - 1);
            self.draw_pile = std::mem::replace(&mut self.discard, top);
            rng::shuffle(&mut self.draw_pile);
            self.log(Log::Round, "Discard pile was shuffled into the draw pile.");
        }
        if self.draw_pile.is_empty() {
            self.add_fresh_deck();
        }
        self.draw_pile.pop().expect("a fresh deck has cards")
    }

    fn add_fresh_deck(&mut self) {
        let chaos = self.chaos.iter().flat_map(|chaos| chaos.affected.iter().chain(&chaos.played).flatten());
        let reveal = self.draw.iter().filter_map(|draw| draw.reveal.as_ref()).map(|reveal| &reveal.card);
        let hands = self.players.iter().flat_map(|player| &player.hand);
        let highest = self.discard.iter().chain(hands).chain(reveal).chain(chaos).map(|card| card.deck).max();
        let deck = highest.map_or(0, |deck| deck + 1);
        let side = self.flip_side.unwrap_or(Side::Light);
        self.draw_pile = crate::cards::fresh_deck(&self.deck_rules(), deck, side);
        self.log(Log::Round, &format!("A fresh deck of {} cards was added to the draw pile.", self.draw_pile.len()));
    }

    pub(super) fn random_color(&self) -> Color {
        rng::pick(&self.colors())
    }
}
