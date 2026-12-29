//! Joining, leaving, hosting, settings and teams.

use super::*;
use crate::rng;
use crate::settings::{Input, TEAM_PLAYERS};

const BOT_NAMES: [&str; 10] = [
    "Bot Ayu",
    "Bot Bima",
    "Bot Citra",
    "Bot Dewa",
    "Bot Eka",
    "Bot Fajar",
    "Bot Gita",
    "Bot Hana",
    "Bot Indra",
    "Bot Joko",
];

fn role_label(role: Role) -> &'static str {
    if role == Role::Waiting { "a waiting player" } else { "a spectator" }
}

fn required_boxes(players: usize, mode: Mode) -> u32 {
    let least = if mode == Mode::Chaos { 2 } else { 1 };
    least.max(players.div_ceil(4) as u32)
}

impl Game {
    pub fn add_player(&mut self, id: Id, nickname: Rc<str>, avatar: Avatar, resume_token: Option<&str>) -> Res<Role> {
        let resumable =
            resume_token.and_then(|token| self.players.iter().position(|player| player.token.as_str() == token));
        if let Some(player) = resumable {
            self.rebind(player, id);
            self.players[player].nickname = nickname;
            self.players[player].avatar = avatar;
            self.connect(player)?;
            return Ok(Role::Player);
        }

        if self.phase != Phase::Lobby {
            let waits = self.phase != Phase::GameEnd && self.settings.mid_game_join;
            let role = if waits { Role::Waiting } else { Role::Spectator };
            self.log(Log::Room, &format!("{nickname} joined as {}.", role_label(role)));
            self.viewers.push(Viewer { id, nickname, avatar, connected: true, role });
            return Ok(role);
        }

        self.remove_disconnected();
        if self.is_full() && !self.drop_last_bot() {
            return fail("room_full", "This room is full.");
        }
        let message = format!("{nickname} joined the room.");
        let is_host = !self.players.iter().any(|player| player.is_host);
        self.seat_player(Player { is_host, ..self.new_player(id, nickname, avatar) });
        self.sync_deck_boxes();
        self.log(Log::Room, &message);
        Ok(Role::Player)
    }

    /// Bots take their turns through the same automation as an absent player.
    pub fn add_bot(&mut self, host: Id) -> Res {
        self.ensure_host(host, "Only the host can add bots.")?;
        if self.phase != Phase::Lobby {
            return fail("settings_locked", "Bots can only join in the lobby.");
        }
        if self.is_full() {
            return fail("room_full", "This room is full.");
        }

        let is_taken = |name: &str| self.players.iter().any(|player| &*player.nickname == name);
        let nickname = BOT_NAMES.into_iter().find(|name| !is_taken(name)).unwrap_or(BOT_NAMES[0]);
        let is_worn = |avatar: &Avatar| self.players.iter().any(|player| player.avatar == *avatar);
        let avatars: Vec<Avatar> = Avatar::ALL.iter().copied().filter(|avatar| !is_worn(avatar)).collect();
        let id = Id::new(&format!("bot-{:016x}", u64::from_be_bytes(rng::bot_id())));
        let bot = self.new_player(id, nickname.into(), rng::pick(&avatars));
        self.seat_player(Player { ready: true, is_bot: true, ..bot });
        self.sync_deck_boxes();
        self.log(Log::Room, &format!("{nickname} joined the room."));
        Ok(())
    }

    fn new_player(&self, id: Id, nickname: Rc<str>, avatar: Avatar) -> Player {
        let open_seat = (0..self.settings.max_players).find(|seat| self.find_seat(*seat).is_none());
        Player {
            id,
            nickname,
            avatar,
            seat: open_seat.unwrap_or(self.players.len() as u32),
            score: 0,
            connected: true,
            away: false,
            is_host: false,
            ready: false,
            called_one: false,
            auto_play: false,
            is_bot: false,
            busted: false,
            missed_turns: 0,
            rank: 0,
            ping: 0,
            team: self.settings.teams.then(|| self.smaller_team()),
            hand: Vec::new(),
            drawn: None,
            token: base64url("", &rng::token()),
        }
    }

    fn seat_player(&mut self, player: Player) {
        let index = self.players.partition_point(|other| other.seat < player.seat);
        self.players.insert(index, player);
    }

    fn is_full(&self) -> bool {
        self.players.len() >= self.settings.max_players as usize
    }

    /// Bots only fill seats, so a person who wants in takes one over.
    fn drop_last_bot(&mut self) -> bool {
        let Some(index) = self.players.iter().rposition(|player| player.is_bot) else { return false };
        let bot = self.players.remove(index);
        self.log(Log::Room, &format!("{} left the room.", bot.nickname));
        true
    }

    fn connect(&mut self, index: usize) -> Res {
        let player = &mut self.players[index];
        let was_connected = std::mem::replace(&mut player.connected, true);
        player.away = false;
        player.missed_turns = 0;
        player.auto_play = false;
        self.assign_host();
        self.sync_pause()?;
        self.sync_dealer();
        if !was_connected {
            self.log(Log::Room, &format!("{} reconnected.", self.name(index)));
        }
        Ok(())
    }

    pub fn set_connected(&mut self, id: Id, connected: bool) -> Res {
        if let Some(viewer) = self.viewers.iter_mut().find(|viewer| viewer.id == id) {
            viewer.connected = connected;
            let message = format!("{} {}.", viewer.nickname, if connected { "reconnected" } else { "disconnected" });
            self.log(Log::Room, &message);
            return Ok(());
        }
        let index = self.player(id)?;
        if connected {
            return self.connect(index);
        }
        let player = &mut self.players[index];
        player.connected = false;
        player.away = false;
        player.ready = false;
        player.missed_turns = 0;
        self.sync_automation(index);
        self.log(Log::Room, &format!("{} disconnected.", self.name(index)));
        self.sync_pause()?;
        self.sync_dealer();
        Ok(())
    }

    pub fn set_away(&mut self, id: Id, away: bool) -> Res {
        let index = self.player(id)?;
        let player = &mut self.players[index];
        if !player.connected {
            return fail("player_disconnected", "You must be connected to change away status.");
        }
        if player.away == away {
            return Ok(());
        }
        player.away = away;
        player.ready &= !away;
        player.missed_turns = 0;
        self.sync_automation(index);
        let news = if away { "is away" } else { "returned to the table" };
        self.log(Log::Room, &format!("{} {news}.", self.name(index)));
        self.sync_pause()?;
        self.sync_dealer();
        Ok(())
    }

    pub fn update_profile(&mut self, id: Id, nickname: Rc<str>, avatar: Option<Avatar>) -> Res {
        if let Some(index) = self.find(id) {
            if !self.players[index].connected {
                return fail("player_disconnected", "You must be connected to update your profile.");
            }
            let previous = std::mem::replace(&mut self.players[index].nickname, nickname.clone());
            if let Some(avatar) = avatar {
                self.players[index].avatar = avatar;
            }
            if previous != nickname {
                self.log(Log::Room, &format!("{previous} is now known as {nickname}."));
            }
            return Ok(());
        }
        if let Some(viewer) = self.viewers.iter_mut().find(|viewer| viewer.id == id) {
            if !viewer.connected {
                return fail("player_disconnected", "You must be connected to update your profile.");
            }
            let previous = std::mem::replace(&mut viewer.nickname, nickname.clone());
            if let Some(avatar) = avatar {
                viewer.avatar = avatar;
            }
            if previous != nickname {
                self.log(Log::Room, &format!("{previous} is now known as {nickname}."));
            }
            return Ok(());
        }
        fail("player_not_found", "Player was not found.")
    }

    /// Players keep their seat when they leave; viewers do not have one. Returns whether `id` was watching.
    pub fn remove_viewer(&mut self, id: Id) -> bool {
        let Some(index) = self.viewers.iter().position(|viewer| viewer.id == id) else { return false };
        let viewer = self.viewers.remove(index);
        self.log(Log::Room, &format!("{} left the room.", viewer.nickname));
        true
    }

    pub fn set_ready(&mut self, id: Id, ready: bool) -> Res {
        let index = self.player(id)?;
        self.players[index].ensure_interactive()?;
        if self.phase != Phase::Lobby {
            return fail("ready_locked", "Ready status can only change in the lobby.");
        }
        self.players[index].ready = ready;
        self.log(Log::Room, &format!("{} is {}.", self.name(index), if ready { "ready" } else { "not ready" }));
        Ok(())
    }

    pub fn set_team(&mut self, id: Id, team: u32) -> Res {
        let index = self.player(id)?;
        self.players[index].ensure_interactive()?;
        if self.phase != Phase::Lobby {
            return fail("settings_locked", "Teams are locked after the game starts.");
        }
        if !self.settings.teams {
            return fail("teams_disabled", "Teams are disabled for this room.");
        }
        self.players[index].team = Some(team);
        Ok(())
    }

    fn ensure_host(&self, id: Id, message: &'static str) -> Res<usize> {
        let index = self.player(id)?;
        self.players[index].ensure_interactive()?;
        if self.players[index].is_host { Ok(index) } else { fail("not_host", message) }
    }

    pub fn update_settings(&mut self, id: Id, input: Input) -> Res {
        let before = &self.settings;
        let leaves_teams =
            self.phase == Phase::RoundEnd && before.teams && input.teams == Some(false) && input.given() == 1;
        if !leaves_teams || self.waiting_starter() != Some(id) {
            self.ensure_host(id, "Only the host can change room settings.")?;
        }
        if self.phase != Phase::Lobby && !leaves_teams {
            return fail("settings_locked", "Room settings are locked after the game starts.");
        }

        let mode = input.mode.unwrap_or(before.mode);
        let target = input.target.unwrap_or(before.target);
        let mut defaults = Input::default();
        if input.mode.is_some() || input.target.is_some() {
            defaults.call = Some(mode != Mode::Chaos && target != Target::LastStand);
        }
        if input.mode.is_some() {
            defaults.deck_boxes = Some(before.deck_boxes.max(required_boxes(self.players.len(), mode)));
        }
        let max_players_given = input.max_players.is_some();
        let mut next = Settings::merge(input.or(defaults).or(before.clone().into()));
        let teams_toggled = next.teams != before.teams;
        if teams_toggled && next.teams {
            self.max_players_before_teams = Some(before.max_players);
        } else if teams_toggled && !max_players_given {
            next.max_players = self.max_players_before_teams.unwrap_or(10);
        }
        if (next.max_players as usize) < self.players.len() {
            return fail("max_players_too_low", "Max players cannot be lower than the current room size.");
        }
        if next.deck_boxes < required_boxes(self.players.len(), next.mode) {
            return fail("deck_boxes_too_low", "Deck boxes cannot be lower than the room minimum.");
        }

        self.settings = next;
        self.encode_settings();
        if teams_toggled {
            for player in &mut self.players {
                player.team = None;
            }
            for index in 0..self.players.len() {
                self.players[index].team = self.settings.teams.then(|| self.smaller_team());
            }
        }
        for index in 0..self.players.len() {
            self.sync_automation(index);
        }
        self.log(Log::Room, "Room settings were updated.");
        Ok(())
    }

    pub fn kick(&mut self, host: Id, target: Id) -> Res {
        self.ensure_host(host, "Only the host can kick players.")?;
        if host == target {
            return fail("invalid_kick", "The host cannot kick themselves.");
        }
        if self.settings.teams && matches!(self.phase, Phase::Dealing | Phase::Playing) {
            return fail("kick_locked_teams", "Players cannot be kicked while a team round is running.");
        }
        if self.phase == Phase::Dealing {
            return fail("round_setup_active", "Players cannot be kicked while cards are being dealt.");
        }
        let index = self.player(target)?;
        if self.phase == Phase::Playing {
            return self.kick_from_round(index);
        }
        let kicked = self.players.remove(index);
        self.log(Log::Room, &format!("{} was kicked from the room.", kicked.nickname));
        Ok(())
    }

    fn kick_from_round(&mut self, index: usize) -> Res {
        if self.draw.is_some() {
            return fail("draw_in_progress", "Wait for the current draw reveal to finish.");
        }
        let target = self.players[index].id;
        let is_target = |id: Option<Id>| id == Some(target);

        // A player who went out waits behind the penalty; losing it must not cost them the win.
        let mut waiting_winner = None;
        if let Some(challenge) = self.challenge.take_if(|it| it.offender == target || it.challenger == target) {
            waiting_winner = Some(challenge.offender);
        }
        self.one_window.take_if(|window| window.player == target);
        self.one_call.take_if(|call| call.player == target);
        self.one_catch.take_if(|claim| claim.target == target || claim.catcher == target);
        let involved = |stack: &mut Stack| {
            stack.target == target
                || is_target(stack.winner)
                || is_target(stack.challenge.map(|(offender, _)| offender))
        };
        if let Some(stack) = self.stack.take_if(involved) {
            waiting_winner = stack.winner.or(waiting_winner);
        }
        self.batch.take_if(|batch| batch.player == target);

        let involved = |chaos: &mut Chaos| {
            chaos.actor == target || is_target(chaos.target) || is_target(chaos.chooser) || is_target(chaos.punished)
        };
        let cleared_chaos = self.chaos.take_if(involved);
        let chaos_seat = match &cleared_chaos {
            Some(chaos) if chaos.actor != target => Some(self.players[self.player(chaos.actor)?].seat),
            _ => None,
        };
        if let Some(chaos) = &mut self.chaos {
            for ids in [&mut chaos.eligible, &mut chaos.auto_targets].into_iter().flatten() {
                ids.retain(|id| *id != target);
            }
        }

        let swap_actor = self.swap.as_ref().map(|swap| swap.actor).filter(|actor| *actor != target);
        self.swap.take_if(|swap| swap.actor == target || is_target(swap.target));
        if let Some(ids) = self.swap.as_mut().and_then(|swap| swap.eligible.as_mut()) {
            ids.retain(|id| *id != target);
        }

        // Resolve the next seat while the target still exists, then fold their
        // cards back into the draw pile so the deck never silently shrinks.
        let seat = self.players[index].seat;
        let was_current = self.current_seat == seat;
        let next_seat = if was_current { self.seat_after(seat, 1) } else { self.current_seat };
        let kicked = self.players.remove(index);
        self.draw_pile.extend(&kicked.hand);
        rng::shuffle(&mut self.draw_pile);
        self.current_seat = chaos_seat.unwrap_or(next_seat);
        // The effect had cleared the turn deadline; without it the current player needs a live timeout again.
        if was_current || (cleared_chaos.is_some() && self.turn_deadline.is_none()) {
            self.set_turn_deadline()?;
        }
        self.log(Log::Room, &format!("{} was kicked from the room.", kicked.nickname));

        if let Some(actor) = swap_actor {
            let actor = self.player(actor)?;
            self.settle_swap_after_kick(actor)?;
        }

        if let Some(winner) = waiting_winner.and_then(|id| self.find(id))
            && self.players[winner].rank == 0
            && self.players[winner].hand.is_empty()
        {
            return self.finish_player(winner);
        }

        if let Some(remaining) = self.last_active() {
            if self.is_last_stand() {
                self.round_winner = self.round_winner.or(Some(self.players[remaining].id));
                // Nobody is left to answer or to turn the deck for.
                self.challenge = None;
                self.stack = None;
                self.flipping = None;
                self.complete_last_stand();
            } else {
                self.complete_round(remaining);
            }
        }
        self.sync_pause()?;
        Ok(())
    }

    fn remove_disconnected(&mut self) {
        let before = self.players.len() + self.viewers.len();
        self.players.retain(|player| player.connected || player.away);
        self.viewers.retain(|viewer| viewer.connected);
        if self.players.len() + self.viewers.len() < before {
            self.assign_host();
            self.log(Log::Room, "Disconnected participants were removed from the room.");
        }
    }

    fn promote_waiting(&mut self) {
        if !self.settings.mid_game_join {
            return;
        }
        while let Some(index) = self.viewers.iter().position(|viewer| viewer.role == Role::Waiting && viewer.connected)
        {
            if self.is_full() && !self.drop_last_bot() {
                break;
            }
            let viewer = self.viewers.remove(index);
            let message = format!("{} joined the next round.", viewer.nickname);
            let mut player = self.new_player(viewer.id, viewer.nickname, viewer.avatar);
            // Partners always share one score, also when one of them is replaced.
            let partner = self.players.iter().find(|other| player.team.is_some() && other.team == player.team);
            player.score = partner.map_or(0, |partner| partner.score);
            self.seat_player(player);
            self.log(Log::Room, &message);
        }
        self.sync_deck_boxes();
        self.assign_host();
    }

    /// Moves everything a player takes part in to the id of their new session.
    fn rebind(&mut self, index: usize, new: Id) {
        let old = std::mem::replace(&mut self.players[index].id, new);
        self.viewers.retain(|viewer| viewer.id != new);
        let swap = |id: &mut Id| {
            if *id == old {
                *id = new;
            }
        };
        let swap_all = |ids: &mut Option<Vec<Id>>| ids.iter_mut().flatten().for_each(swap);

        if let Some(challenge) = &mut self.challenge {
            swap(&mut challenge.offender);
            swap(&mut challenge.challenger);
        }
        if let Some(window) = &mut self.one_window {
            swap(&mut window.player);
        }
        if let Some(call) = &mut self.one_call {
            swap(&mut call.player);
        }
        if let Some(claim) = &mut self.one_catch {
            swap(&mut claim.catcher);
            swap(&mut claim.target);
        }
        if let Some(stack) = &mut self.stack {
            swap(&mut stack.target);
            stack.winner.iter_mut().for_each(swap);
            stack.challenge.iter_mut().for_each(|(offender, _)| swap(offender));
        }
        if let Some(batch) = &mut self.batch {
            swap(&mut batch.player);
        }
        if let Some(flipping) = &mut self.flipping {
            swap(&mut flipping.player);
        }
        self.round_winner.iter_mut().chain(&mut self.game_winner).for_each(swap);
        if let Some(chaos) = &mut self.chaos {
            swap(&mut chaos.actor);
            [&mut chaos.target, &mut chaos.chooser, &mut chaos.punished].into_iter().flatten().for_each(swap);
            swap_all(&mut chaos.eligible);
            swap_all(&mut chaos.auto_targets);
        }
        if let Some(hands) = &mut self.swap {
            swap(&mut hands.actor);
            hands.target.iter_mut().for_each(swap);
            swap_all(&mut hands.eligible);
        }
        if let Some(draw) = &mut self.draw {
            swap(&mut draw.player);
            match &mut draw.then {
                Then::FinishChaos { actor } => swap(actor),
                Then::NextTurn { offender, .. } => offender.iter_mut().for_each(swap),
                Then::Win(winner) => swap(winner),
                Then::Turn { .. } => {}
            }
        }
        if let Some(deal) = &mut self.deal {
            swap(&mut deal.first);
            deal.dealer.iter_mut().for_each(swap);
            match deal.event.as_mut().map(|event| &mut event.kind) {
                Some(DealKind::Shuffle { player }) => swap(player),
                Some(DealKind::Cards { targets, .. }) => targets.iter_mut().for_each(swap),
                Some(DealKind::Opening { .. }) | None => {}
            }
        }
        self.placements.iter_mut().for_each(|placement| swap(&mut placement.player));
        if let Some(score) = &mut self.round_score {
            swap(&mut score.winner);
            score.players.iter_mut().for_each(|hand| swap(&mut hand.player));
        }
    }

    fn sync_deck_boxes(&mut self) {
        let least = required_boxes(self.players.len(), self.settings.mode);
        if self.settings.deck_boxes < least {
            self.settings.deck_boxes = least;
            self.encode_settings();
        }
    }

    fn sync_automation(&mut self, index: usize) {
        let player = &mut self.players[index];
        player.auto_play = (!player.connected || player.away) && self.settings.absent != Absent::None;
    }

    // ----- Teams -----

    fn smaller_team(&self) -> u32 {
        let size = |team| self.players.iter().filter(|player| player.team == Some(team)).count();
        u32::from(size(1) < size(0))
    }

    /// Checked against the table as the round would find it, so a refused start changes nothing.
    fn ensure_teams_ready(&self) -> Res {
        let staying = self.players.iter().filter(|player| player.connected || player.away);
        let joins = |viewer: &&Viewer| viewer.role == Role::Waiting && viewer.connected;
        let joining = if self.phase == Phase::RoundEnd && self.settings.mid_game_join {
            self.viewers.iter().filter(joins).count()
        } else {
            0
        };
        if (staying.clone().count() + joining).min(self.settings.max_players as usize) != TEAM_PLAYERS {
            return fail("teams_need_four", "Team play needs exactly four players.");
        }
        let size = |team| staying.clone().filter(|player| player.team == Some(team)).count();
        if size(0).max(size(1)) > TEAM_PLAYERS / 2 {
            return fail("teams_unbalanced", "Each team needs two players.");
        }
        Ok(())
    }

    fn reseat_teams(&mut self) {
        let first = self.players[0].team;
        let (leading, trailing): (Vec<Player>, Vec<Player>) =
            std::mem::take(&mut self.players).into_iter().partition(|player| player.team == first);
        for (lead, trail) in leading.into_iter().zip(trailing) {
            self.players.extend([lead, trail]);
        }
        for (seat, player) in self.players.iter_mut().enumerate() {
            player.seat = seat as u32;
        }
    }

    // ----- Host -----

    fn heir(&self) -> Option<usize> {
        let people = (0..self.players.len()).filter(|index| !self.players[*index].is_bot);
        let connected = people.filter(|index| self.players[*index].connected);
        connected.clone().find(|index| !self.players[*index].away).or_else(|| connected.clone().next())
    }

    fn make_host(&mut self, index: usize) {
        self.players[index].is_host = true;
        self.log(Log::Room, &format!("{} is now the host.", self.name(index)));
    }

    fn assign_host(&mut self) {
        if self.players.iter().any(|player| player.is_host) {
            return;
        }
        if let Some(index) = self.heir().or_else(|| self.players.iter().position(|player| !player.is_bot)) {
            self.make_host(index);
        }
    }

    /// For a host whose reconnect grace is over; without one nobody could start the next round.
    pub fn hand_over_host(&mut self, leaving: Id) -> bool {
        let Some(host) = self.players.iter().position(|player| player.is_host) else { return false };
        if self.players[host].id != leaving || self.players[host].connected {
            return false;
        }
        let heir = self.heir();
        if heir.is_none() && matches!(self.phase, Phase::Lobby | Phase::GameEnd) {
            return false;
        }
        self.players[host].is_host = false;
        if let Some(index) = heir {
            self.make_host(index);
        }
        true
    }

    /// After the last human host's grace expires, the first eligible newcomer
    /// may start a fresh round. No previous hand, identity or score is claimed.
    pub fn waiting_starter(&self) -> Option<Id> {
        if self.phase != Phase::RoundEnd
            || !self.settings.mid_game_join
            || self.players.iter().any(|p| p.is_host || (p.connected && !p.is_bot))
        {
            return None;
        }
        let mut queue = self.viewers.iter().filter(|v| v.connected && v.role == Role::Waiting);
        let first = queue.next()?;
        (self.players.iter().any(|p| p.connected) || queue.next().is_some()).then_some(first.id)
    }

    // ----- Rounds -----

    pub fn start_round(&mut self) -> Res {
        if matches!(self.phase, Phase::Dealing | Phase::Playing) {
            return fail("game_in_progress", "This round is already in progress.");
        }
        if self.phase == Phase::GameEnd {
            return fail("game_finished", "This game has already ended.");
        }
        if self.settings.teams {
            self.ensure_teams_ready()?;
        }
        self.remove_disconnected();
        if self.phase == Phase::RoundEnd {
            self.promote_waiting();
        } else {
            if self.players.iter().any(|player| player.connected && !player.ready && !player.is_host) {
                return fail("players_not_ready", "All non-host players must be ready.");
            }
            let before = self.players.len();
            self.players.retain(|player| player.connected);
            if self.players.len() < before {
                self.assign_host();
                self.log(Log::Room, "Disconnected lobby players were removed before the round started.");
            }
        }
        if self.players.len() < 2 {
            return fail("not_enough_players", "At least two player seats are required.");
        }
        if self.settings.teams {
            self.reseat_teams();
        }

        self.phase = Phase::Dealing;
        self.clockwise = true;
        self.flip_side = (self.settings.mode == Mode::Flip).then_some(Side::Light);
        self.sync_deck_boxes();
        self.draw_pile = crate::cards::build_deck(&self.deck_rules(), self.settings.deck_boxes);
        self.discard.clear();
        self.clear_pending();
        self.deal = None;
        self.round_winner = None;
        self.game_winner = None;
        self.round_score = None;
        self.round += 1;
        for player in &mut self.players {
            player.hand.clear();
            player.called_one = false;
            player.ready = false;
            player.drawn = None;
            player.rank = 0;
            player.busted = false;
        }

        let previous = std::mem::take(&mut self.placements);
        let host = self.players.iter().position(|player| player.is_host).unwrap_or(0);
        let find = |wanted: &dyn Fn(&&Placement) -> bool| {
            previous.iter().find(wanted).and_then(|placement| self.find(placement.player))
        };
        let first = if previous.is_empty() { host } else { find(&|it| it.rank == 1).unwrap_or(0) };
        let preferred = find(&|it| it.is_loser).unwrap_or(host);
        let last_stand = self.is_last_stand();
        let dealer = if self.players[preferred].can_deal() { Some(preferred) } else { self.next_dealer() };

        self.current_seat = self.players[first].seat;
        self.deal = Some(Deal {
            dealer: dealer.filter(|_| last_stand).map(|index| self.players[index].id),
            first: self.players[first].id,
            stage: if last_stand { Stage::ShuffleChoice } else { Stage::Auto },
            hand_size: crate::cards::hand_size(self.settings.mode),
            ready: 0,
            total: self.players.len(),
            deadline: last_stand.then_some(self.now + deal::INACTIVITY_MS),
            event: None,
        });
        self.log(Log::Deal, &format!("Round {} dealing started.", self.round));
        if !last_stand {
            self.schedule_auto_deal()?;
        }
        Ok(())
    }
}
