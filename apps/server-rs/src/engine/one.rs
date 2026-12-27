//! Calling One and catching players who forgot.
//!
//! Both are judged by when a player acted, not by when the packet arrived. A claim
//! waits until any earlier action that is still on the wire has come in.

use super::*;
use crate::rng;

const WINDOW_MS: i64 = 4_000;
const CALL_SETTLE_MS: i64 = 100;
const CLAIM_JITTER_MS: i64 = 40;
/// Bots leave people room to react first.
const BOT_CALL_DELAY_MS: (i64, i64) = (1_100, 2_600);
const BOT_CATCH_DELAY_MS: (i64, i64) = (2_200, 3_600);
const BOT_CATCH_CHANCE: f64 = 0.55;

impl Game {
    pub fn call_one(&mut self, id: Id, automated: bool) -> Res {
        self.ensure_playing()?;
        self.ensure_nothing_moves()?;
        self.ensure_no_effect()?;
        self.ensure_not_paused()?;
        let index = self.player(id)?;
        let player = &self.players[index];
        if !automated {
            player.ensure_interactive()?;
        }
        if self.one_call.as_ref().is_some_and(|call| call.player == id) {
            return Ok(());
        }
        let now = self.now;
        let is_open = |window: &OneWindow| window.player == id && (window.opens..=window.deadline).contains(&now);
        if player.rank > 0 || player.hand.len() != 1 || !self.one_window.as_ref().is_some_and(is_open) {
            return fail("cannot_call_one", "You can only call One while your One window is open.");
        }

        // An absent player cannot be caught while the automation covers for them.
        if automated {
            self.one_call = None;
            self.confirm_one(index);
            return Ok(());
        }

        let effective = now - player.uplink_delay();
        if self.one_catch.as_ref().is_some_and(|claim| claim.effective < effective) {
            return Ok(());
        }
        self.one_catch = None;
        let resolves = (now + CALL_SETTLE_MS).max(self.claim_settles_at(effective, id, index));
        self.one_call = Some(OneCall { player: id, effective, resolves });
        Ok(())
    }

    fn confirm_one(&mut self, index: usize) {
        self.players[index].called_one = true;
        self.one_window = None;
        let actor = Some(self.players[index].id);
        self.log_with(Log::One, &format!("{} called One.", self.name(index)), Event { actor, ..Event::new(Show::One) });
    }

    /// When every action taken before `effective` by somebody else who can still claim this window has arrived.
    fn claim_settles_at(&self, effective: i64, claimant: Id, owner: usize) -> i64 {
        let owner = &self.players[owner];
        let is_rival = |player: &&Player| {
            let is_partner = player.id != owner.id && self.settings.teams && player.team == owner.team;
            player.id != claimant && player.is_available() && !is_partner
        };
        let delays = self.players.iter().filter(is_rival).map(Player::uplink_delay).filter(|delay| *delay > 0);
        delays.max().map_or(effective, |delay| effective + delay + CLAIM_JITTER_MS)
    }

    pub fn catch_one(&mut self, catcher_id: Id, target_id: Id) -> Res {
        self.ensure_playing()?;
        self.ensure_nothing_moves()?;
        self.ensure_not_paused()?;
        let catcher_index = self.player(catcher_id)?;
        let catcher = &self.players[catcher_index];
        catcher.ensure_interactive()?;
        let target_index = self.player(target_id)?;
        let target = &self.players[target_index];
        if catcher_id == target_id {
            return fail("catch_failed", "You cannot catch yourself.");
        }
        if self.settings.teams && catcher.team == target.team {
            return fail("cannot_catch_partner", "You cannot catch your own partner.");
        }

        let now = self.now;
        let effective = now - catcher.uplink_delay();
        let call = self.one_call.as_ref().filter(|call| call.player == target_id);
        let deadline_moves_to = call.map_or(0, |call| call.resolves);
        let is_open = |window: &OneWindow| {
            window.player == target_id && (window.opens..=window.deadline.max(deadline_moves_to)).contains(&now)
        };
        if catcher.rank > 0
            || target.rank > 0
            || target.called_one
            || target.hand.len() != 1
            || !self.one_window.as_ref().is_some_and(is_open)
            || call.is_some_and(|call| effective >= call.effective)
        {
            return fail("catch_failed", "That player cannot be caught now.");
        }

        if self.one_catch.as_ref().is_some_and(|rival| rival.effective <= effective) {
            return Ok(());
        }
        self.one_call = None;
        self.one_catch = None;
        let resolves = self.claim_settles_at(effective, catcher_id, target_index);
        if resolves > now {
            self.one_catch = Some(OneCatch { catcher: catcher_id, target: target_id, effective, resolves });
            return Ok(());
        }
        self.confirm_catch(catcher_index, target_index)
    }

    fn confirm_catch(&mut self, catcher: usize, target: usize) -> Res {
        // The caught player must not be credited with a One call they never made.
        let target_id = self.players[target].id;
        self.close_one_window(target_id);
        let message = format!("{} caught {}.", self.name(catcher), self.name(target));
        self.log_with(
            Log::One,
            &message,
            Event {
                actor: Some(self.players[catcher].id),
                targets: Some(vec![target_id]),
                amount: Some(2),
                ..Event::new(Show::Catch)
            },
        );
        self.queue_draw(target, 2, Reason::Catch, Then::NextTurn { offender: None, keep_one: false })
    }

    pub(super) fn resolve_one_catch(&mut self) -> Res<bool> {
        let (now, paused) = (self.now, self.paused);
        let Some(claim) = self.one_catch.take_if(|claim| now >= claim.resolves && !paused) else { return Ok(false) };
        let has_window = self.one_window.as_ref().is_some_and(|window| window.player == claim.target);
        if let (Some(catcher), Some(target)) = (self.find(claim.catcher), self.find(claim.target))
            && self.phase == Phase::Playing
            && self.players[target].hand.len() == 1
            && has_window
        {
            self.confirm_catch(catcher, target)?;
        }
        Ok(true)
    }

    pub(super) fn resolve_one_call(&mut self) -> Res<bool> {
        if self.one_call.as_ref().is_none_or(|call| self.now < call.resolves) {
            return Ok(false);
        }
        self.finalize_one_call();
        self.settle_stack()?;
        Ok(true)
    }

    pub(super) fn finalize_one_call(&mut self) {
        let Some(call) = self.one_call.take() else { return };
        let has_window = self.one_window.as_ref().is_some_and(|window| window.player == call.player);
        if let Some(index) = self.find(call.player)
            && self.phase == Phase::Playing
            && self.players[index].rank == 0
            && self.players[index].hand.len() == 1
            && has_window
        {
            self.confirm_one(index);
        }
    }

    /// Lets every client hide its buttons together. Missing the call only costs cards when somebody catches it.
    pub(super) fn expire_one_window(&mut self) -> Res<bool> {
        if self.one_window.is_none() || self.has_one_window() {
            return Ok(false);
        }
        self.settle_stack()?;
        Ok(true)
    }

    pub(super) fn close_one_window(&mut self, id: Id) {
        self.one_window.take_if(|window| window.player == id);
        self.one_call.take_if(|call| call.player == id);
        self.one_catch.take_if(|claim| claim.target == id);
    }

    /// Whether a window is still open; one that has run out is closed on the way.
    pub(super) fn has_one_window(&mut self) -> bool {
        let Some(window) = &self.one_window else { return false };
        let (owner, is_over) = (window.player, self.now > window.deadline);
        let is_claimed = self.one_call.as_ref().is_some_and(|call| call.player == owner)
            || self.one_catch.as_ref().is_some_and(|claim| claim.target == owner);
        if is_over && !is_claimed {
            self.close_one_window(owner);
            return false;
        }
        true
    }

    pub(super) fn ensure_no_one_window(&mut self) -> Res {
        if self.has_one_window() {
            return fail("one_window_active", "Resolve the One window first.");
        }
        Ok(())
    }

    pub(super) fn ensure_no_one_claim(&mut self) -> Res {
        if self.one_catch.is_some() {
            return fail("one_call_pending", "A Catch is still being resolved.");
        }
        if self.one_call.as_ref().is_some_and(|call| self.now < call.resolves) {
            return fail("one_call_pending", "A One call is still being resolved.");
        }
        self.finalize_one_call();
        Ok(())
    }

    /// Opens the window once everybody, the owner included, can have received the snapshot.
    pub(super) fn update_one_window(&mut self, index: usize) {
        let player = &mut self.players[index];
        let id = player.id;
        if self.settings.call && player.rank > 0 {
            return self.close_one_window(id);
        }
        let last_card = player.hand.len() == 1;
        if !self.settings.call || !last_card {
            player.called_one = false;
            return self.close_one_window(id);
        }

        let opens = self.now + self.sync_lead(200, 150, |player| player.connected && !player.away);
        self.finalize_one_call();
        self.players[index].called_one = false;
        self.one_window = Some(OneWindow { player: id, opens, deadline: opens + WINDOW_MS });
        self.bot_plan = self.plan_bot(index, opens);
    }

    /// Flip and moving hands settle the One state themselves once their effect resolves.
    pub(super) fn update_one_window_for(&mut self, index: usize, value: Val) {
        if value == FLIP {
            return;
        }
        if self.swaps_hands(index, value) {
            self.players[index].called_one = false;
            return self.close_one_window(self.players[index].id);
        }
        self.update_one_window(index);
    }

    fn plan_bot(&self, owner: usize, opens: i64) -> Option<BotPlan> {
        let between = |(min, max): (i64, i64)| opens + min + (rng::unit() * (max - min) as f64) as i64;
        let owner = &self.players[owner];
        if owner.is_bot {
            return Some(BotPlan { bot: owner.id, call: true, at: between(BOT_CALL_DELAY_MS) });
        }
        let is_partner = |player: &Player| self.settings.teams && player.team == owner.team;
        let catches = |player: &&Player| player.is_bot && player.rank == 0 && !is_partner(player);
        let catchers: Vec<Id> = self.players.iter().filter(catches).map(|player| player.id).collect();
        if catchers.is_empty() || rng::unit() >= BOT_CATCH_CHANCE {
            return None;
        }
        Some(BotPlan { bot: rng::pick(&catchers), call: false, at: between(BOT_CATCH_DELAY_MS) })
    }

    pub(super) fn bot_plan_at(&self) -> Option<i64> {
        let is_free = self.phase == Phase::Playing
            && !self.paused
            && self.one_window.is_some()
            && self.one_call.is_none()
            && self.one_catch.is_none()
            && !self.is_busy();
        self.bot_plan.as_ref().filter(|_| is_free).map(|plan| plan.at)
    }

    pub(super) fn play_bot_plan(&mut self) -> Res {
        let (Some(plan), Some(window)) = (self.bot_plan.take(), &self.one_window) else { return Ok(()) };
        let (owner, is_over) = (window.player, self.now > window.deadline);
        // A plan that no longer fits is dropped.
        if is_over || !self.find(plan.bot).is_some_and(|bot| self.players[bot].rank == 0) {
            return Ok(());
        }
        if plan.call { self.call_one(plan.bot, true) } else { self.catch_one(plan.bot, owner) }
    }
}
