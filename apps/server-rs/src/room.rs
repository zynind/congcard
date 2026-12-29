//! One table: who is connected to it, what they may send and what they get to see.

use crate::actions::{self, INVALID};
use crate::chat;
use crate::engine::Game;
use crate::frame::Frame;
use crate::net::Net;
use crate::rng;
use crate::types::*;
use crate::wire::{Dec, Value};
use crate::ws::{Message, close, protocol};

pub const MAX_CLIENTS: usize = 40;
/// Time between getting a seat over HTTP and opening the socket.
const SEAT_MS: i64 = 15_000;
const ACTION_LIMIT: u32 = 80;
const ACTION_WINDOW_MS: i64 = 10_000;
const EMOTE_COOLDOWN_MS: i64 = 1_500;
const CHAT_COOLDOWN_MS: i64 = 1_000;
/// Pings alone are not worth a message more often than this.
const PING_FLUSH_MS: i64 = 2_000;
const MIN_TICK_MS: i64 = 10;
const RETRY_TICK_MS: i64 = 100;
const NEVER: i64 = i64::MAX;

/// What the rooms share.
pub struct Context {
    pub net: Net,
    pub now: i64,
    pub grace_ms: i64,
    pub desk: Desk,
}

/// Buffers for the messages of one broadcast.
#[derive(Default)]
pub struct Desk {
    next: Frame,
    shared: Message,
    own: Message,
}

/// Counts requests in a fixed window.
#[derive(Default)]
pub struct Bucket {
    count: u32,
    pub resets: i64,
}

impl Bucket {
    pub fn take(&mut self, now: i64, limit: u32, window: i64) -> bool {
        if now >= self.resets {
            *self = Self { count: 0, resets: now + window };
        }
        self.count += 1;
        self.count <= limit
    }
}

struct Session {
    id: Id,
    link: Link,
    /// Lets this session, and nobody else, come back.
    token: Id,
    takes_deltas: bool,
    /// The frame this client has; 0 if it needs a full snapshot.
    synced: u32,
    actions: Bucket,
    last_emote: i64,
    last_chat: i64,
}

enum Link {
    Reserved { options: Value, until: i64 },
    Online(usize),
    Dropped { until: i64 },
}

/// Why a socket does not get a seat.
pub struct Refusal {
    pub code: u16,
    pub message: &'static str,
}

const SEAT_GONE: Refusal = Refusal { code: 524, message: "seat reservation expired." };
const BAD_OPTIONS: Refusal = Refusal { code: 526, message: "Join options are invalid." };

pub struct Room {
    game: Game,
    sessions: Vec<Session>,
    /// What the clients have; its id is 0 before the first broadcast.
    frame: Frame,
    frames: u32,
    chats: u32,
    ping_changed: bool,
    next_ping_flush: i64,
    tick_at: i64,
    /// An empty room stays this long for the first player.
    keep_until: i64,
    /// Earliest time the server is going to call `run_due`.
    pub scheduled: i64,
}

impl Room {
    pub fn new(game: Game, now: i64) -> Self {
        Self::with_keep_until(game, now + SEAT_MS)
    }

    pub fn restored(game: Game, keep_until: i64) -> Self {
        Self::with_keep_until(game, keep_until)
    }

    fn with_keep_until(game: Game, keep_until: i64) -> Self {
        Self {
            game,
            sessions: Vec::new(),
            frame: Frame::default(),
            frames: 0,
            chats: 0,
            ping_changed: false,
            next_ping_flush: 0,
            tick_at: NEVER,
            keep_until,
            scheduled: NEVER,
        }
    }

    pub fn game(&self) -> &Game {
        &self.game
    }

    pub fn game_mut(&mut self) -> &mut Game {
        &mut self.game
    }

    pub fn code(&self) -> &str {
        &self.game.code
    }

    pub fn conns(&self) -> impl Iterator<Item = usize> + '_ {
        self.sessions.iter().filter_map(Session::conn)
    }

    pub fn is_over(&self, now: i64) -> bool {
        self.sessions.is_empty() && now >= self.keep_until
    }

    /// When something happens without a client asking for it.
    pub fn due(&self) -> i64 {
        let seats = self.sessions.iter().map(|session| session.link.until()).min();
        seats.unwrap_or(self.keep_until).min(self.tick_at)
    }

    fn find(&self, id: Id) -> Option<usize> {
        self.sessions.iter().position(|session| session.id == id)
    }

    // ----- Coming and going -----

    /// Holds a seat for somebody who is about to connect. Nothing if the room is full.
    pub fn reserve(&mut self, options: Value, now: i64) -> Option<Id> {
        if self.sessions.len() >= MAX_CLIENTS {
            return None;
        }
        let id = short_id();
        self.sessions.push(Session {
            id,
            link: Link::Reserved { options, until: now + SEAT_MS },
            token: short_id(),
            takes_deltas: false,
            synced: 0,
            actions: Bucket::default(),
            last_emote: 0,
            last_chat: 0,
        });
        Some(id)
    }

    /// The session that `token` may continue. Its old connection, if there still is one, ends here.
    pub fn resume(&mut self, cx: &mut Context, token: &str) -> Option<Id> {
        let index = self.sessions.iter().position(|session| session.has_token(token))?;
        let id = self.sessions[index].id;
        self.take_over(cx, index).then_some(id)
    }

    /// Returns whether there is a seat to take over.
    fn take_over(&mut self, cx: &mut Context, index: usize) -> bool {
        let Link::Online(conn) = self.sessions[index].link else { return true };
        cx.net.close(conn, close::WITH_ERROR, cx.now);
        self.hold_seat(cx, index)
    }

    pub fn connect(&mut self, cx: &mut Context, conn: usize, id: Id, token: Option<&str>) -> Result<(), Refusal> {
        let index = self.find(id).ok_or(SEAT_GONE)?;
        let session = &mut self.sessions[index];
        if let Link::Reserved { options, .. } = &mut session.link {
            let options = std::mem::replace(options, Value::Nil);
            let joined = self.join(index, &options);
            if joined.is_err() {
                self.sessions.remove(index);
            }
            joined?;
            self.keep_until = 0;
        } else {
            if !token.is_some_and(|token| session.has_token(token)) {
                return Err(SEAT_GONE);
            }
            if !self.take_over(cx, index) {
                return Err(SEAT_GONE);
            }
            if let Err(error) = self.game.set_connected(id, true) {
                // The place was given away or the player was kicked in the meantime.
                self.leave(cx, index);
                return Err(Refusal { code: 0, message: error.message });
            }
        }

        let session = &mut self.sessions[index];
        session.link = Link::Online(conn);
        session.token = short_id();
        session.synced = 0;
        let token = session.token;
        cx.net.send_with(conn, |message| message.joined(token));
        // The client answers once it is ready for more.
        cx.net.hold(conn);
        self.broadcast(cx);
        Ok(())
    }

    fn join(&mut self, index: usize, options: &Value) -> Result<(), Refusal> {
        let text = |name: &str| options.get(name).map(|value| value.as_str().ok_or(BAD_OPTIONS)).transpose();
        let nickname = chat::trim(text("nickname")?.unwrap_or(""));
        let avatar = text("avatarId")?.and_then(Avatar::parse);
        let deltas = options.get("supportsDelta").map(|value| value.as_bool().ok_or(BAD_OPTIONS)).transpose()?;
        let resume_token = text("resumeToken")?;
        let (Some(avatar), 1..=20) = (avatar, chat::utf16_len(nickname)) else { return Err(BAD_OPTIONS) };

        let session = &mut self.sessions[index];
        session.takes_deltas = deltas.unwrap_or(false);
        let joined = self.game.add_player(session.id, nickname.into(), avatar, resume_token);
        joined.map(drop).map_err(|error| Refusal { code: 0, message: error.message })
    }

    /// The connection is gone. Whoever did not leave on purpose may come back.
    pub fn disconnect(&mut self, cx: &mut Context, conn: usize, on_purpose: bool) {
        let Some(index) = self.sessions.iter().position(|session| session.conn() == Some(conn)) else { return };
        if on_purpose {
            return self.leave(cx, index);
        }
        // Somebody who never finished joining has no token to come back with.
        let has_joined = !cx.net.is_held(conn);
        if self.hold_seat(cx, index) && !has_joined {
            self.leave(cx, index);
        }
    }

    /// Returns whether there still is a seat to hold; kicked players have none.
    fn hold_seat(&mut self, cx: &mut Context, index: usize) -> bool {
        let session = &mut self.sessions[index];
        session.link = Link::Dropped { until: cx.now + cx.grace_ms };
        session.synced = 0;
        if self.game.set_connected(session.id, false).is_err() {
            self.leave(cx, index);
            return false;
        }
        self.broadcast(cx);
        true
    }

    fn leave(&mut self, cx: &mut Context, index: usize) {
        let id = self.sessions.remove(index).id;
        let mut changed = self.game.remove_viewer(id);
        if !changed && let Some(player) = self.game.find(id) {
            if self.game.players[player].connected {
                changed = self.game.set_connected(id, false).is_ok();
            }
            changed |= self.game.hand_over_host(id);
        }
        if changed {
            self.broadcast(cx);
        }
    }

    // ----- Messages -----

    pub fn receive(&mut self, cx: &mut Context, conn: usize, bytes: &[u8]) {
        let Some(index) = self.sessions.iter().position(|session| session.conn() == Some(conn)) else { return };
        let Some((code, rest)) = bytes.split_first() else { return };
        match code & protocol::CODE_MASK {
            protocol::JOIN_ROOM => cx.net.release(conn),
            protocol::PING => cx.net.send_with(conn, |message| message.byte(protocol::PING)),
            protocol::LEAVE_ROOM => {
                cx.net.close(conn, close::CONSENTED, cx.now);
                self.leave(cx, index);
            }
            protocol::ROOM_DATA if self.act(cx, conn, index, rest).is_none() => {
                cx.net.close(conn, close::WITH_ERROR, cx.now);
                self.hold_seat(cx, index);
            }
            _ => {}
        }
    }

    /// Returns nothing for a message that no client of ours would send.
    fn act(&mut self, cx: &mut Context, conn: usize, index: usize, bytes: &[u8]) -> Option<()> {
        let mut reader = Dec::new(bytes);
        let kind = reader.value()?;
        let kind = kind.as_str()?;
        let body = if reader.rest.is_empty() { Value::Undefined } else { reader.value()? };
        if !reader.rest.is_empty() {
            return None;
        }
        let session = &mut self.sessions[index];
        let id = session.id;
        let allowed = session.actions.take(cx.now, ACTION_LIMIT, ACTION_WINDOW_MS);

        let result = match kind {
            // Floods of these are dropped without an answer, so that they cannot cause more traffic than they cost.
            "room.ping" | "room.resync" if !allowed => return Some(()),
            "room.ping" => {
                self.note_ping(cx.now, id, &body);
                return Some(());
            }
            "room.resync" => {
                self.resync(cx, conn, index);
                return Some(());
            }
            _ if !allowed => {
                send_error(cx, conn, &GameError { code: "rate_limited", message: "Too many actions. Slow down." });
                return Some(());
            }
            "chat.emote" => self.emote(cx, index, &body),
            "chat.send" => self.chat(cx, index, &body),
            kind => actions::perform(&mut self.game, id, kind, &body)?.map(|()| self.broadcast(cx)),
        };
        if let Err(error) = result {
            send_error(cx, conn, &error);
            // The client may have shown the move already, so it gets everything again, now and next time.
            self.sessions[index].synced = 0;
            cx.desk.next.capture(&mut self.game, 0);
            self.send_full(cx, conn, id);
        }
        Some(())
    }

    /// Sends the frame on the desk.
    fn send_full(&self, cx: &mut Context, conn: usize, id: Id) {
        let Context { net, desk, .. } = cx;
        net.send(conn, desk.own.data("state", |e| desk.next.put_full(e, &self.game, id)));
    }

    fn resync(&mut self, cx: &mut Context, conn: usize, index: usize) {
        if self.frame.id == 0 {
            return self.broadcast(cx);
        }
        std::mem::swap(&mut cx.desk.next, &mut self.frame);
        self.send_full(cx, conn, self.sessions[index].id);
        std::mem::swap(&mut cx.desk.next, &mut self.frame);
        self.sessions[index].synced = self.frame.id;
    }

    fn note_ping(&mut self, now: i64, id: Id, body: &Value) {
        let Some(index) = self.game.find(id) else { return };
        let ping = body.get("ping").and_then(Value::as_num).unwrap_or(0.0);
        let round = |number: f64| (number + 0.5).floor() as i64;
        let ping = round(ping.clamp(0.0, 60_000.0));
        let player = &mut self.game.players[index];
        // One slow sample behind a burst of messages must not stretch the timing of the whole table.
        let smooth = if player.ping == 0 { ping } else { round(player.ping as f64 * 0.6 + ping as f64 * 0.4) };
        if player.ping != smooth {
            player.ping = smooth;
            self.ping_changed = true;
            self.plan_tick(now);
        }
    }

    fn emote(&mut self, cx: &mut Context, index: usize, body: &Value) -> Res {
        let emote = body.get("emoteId").and_then(Value::as_str).and_then(Emote::parse).ok_or(INVALID)?;
        let id = self.sessions[index].id;
        self.game.ensure_can_emote(id)?;
        if cx.now - self.sessions[index].last_emote >= EMOTE_COOLDOWN_MS {
            self.sessions[index].last_emote = cx.now;
            let message = cx.desk.own.data("chat.emote", |e| {
                e.field("playerId", &id);
                e.field("emoteId", &emote);
            });
            self.conns().for_each(|conn| cx.net.send(conn, message));
        }
        Ok(())
    }

    fn chat(&mut self, cx: &mut Context, index: usize, body: &Value) -> Res {
        let raw = body.get("text").and_then(Value::as_str).filter(|raw| chat::utf16_len(raw) <= 1_000);
        let text = raw.and_then(chat::normalize).ok_or(INVALID)?;
        let id = self.sessions[index].id;
        let player = self.game.ensure_can_chat(id)?;
        if cx.now - self.sessions[index].last_chat < CHAT_COOLDOWN_MS {
            return fail("rate_limited", "Too many messages. Slow down.");
        }
        self.sessions[index].last_chat = cx.now;
        self.chats += 1;
        let message = cx.desk.own.data("chat.message", |e| {
            e.field("id", &self.chats);
            e.field("playerId", &id);
            e.field("nickname", &*self.game.players[player].nickname);
            e.field("text", text.as_str());
        });
        self.conns().for_each(|conn| cx.net.send(conn, message));
        Ok(())
    }

    // ----- Time -----

    /// Must be called before anything else happens at a new time.
    pub fn set_time(&mut self, now: i64) {
        self.game.now = now;
    }

    pub fn run_due(&mut self, cx: &mut Context) {
        while let Some(index) = self.sessions.iter().position(|session| session.link.until() <= cx.now) {
            match self.sessions[index].link {
                Link::Dropped { .. } => self.leave(cx, index),
                _ => drop(self.sessions.remove(index)),
            }
        }
        if self.tick_at > cx.now {
            return;
        }
        self.tick_at = NEVER;
        match self.game.tick() {
            Ok(changed) if changed || (self.ping_changed && cx.now >= self.next_ping_flush) => self.broadcast(cx),
            Ok(_) => self.plan_tick(cx.now),
            Err(_) => self.tick_at = cx.now + RETRY_TICK_MS,
        }
    }

    fn plan_tick(&mut self, now: i64) {
        let flush = (self.ping_changed && self.conns().next().is_some()).then_some(self.next_ping_flush);
        self.tick_at = match self.game.next_wake().into_iter().chain(flush).min() {
            // Waking up too early is harmless, and moving the tick again and again could put it off forever.
            Some(wake) => self.tick_at.min(wake.max(now + MIN_TICK_MS)),
            None => NEVER,
        };
    }

    // ----- Snapshots -----

    fn broadcast(&mut self, cx: &mut Context) {
        self.ping_changed = false;
        self.next_ping_flush = cx.now + PING_FLUSH_MS;
        self.plan_tick(cx.now);
        if self.conns().next().is_none() {
            self.frame.id = 0;
            return;
        }

        self.frames += 1;
        let Context { net, desk, .. } = cx;
        let Desk { next, shared, own } = desk;
        next.capture(&mut self.game, self.frames);
        let (base, game) = (&self.frame, &self.game);
        // Everybody who only watches a move gets the same bytes.
        let (mut shared, mut watching): (_, &[u8]) = (Some(shared), &[]);
        for session in &mut self.sessions {
            let Some(conn) = session.conn() else { continue };
            let id = session.id;
            if !session.takes_deltas || base.id == 0 || session.synced != base.id {
                net.send(conn, own.data("state", |e| next.put_full(e, game, id)));
            } else if next.is_ordinary(base, id) {
                if let Some(shared) = shared.take() {
                    watching = shared.data("state.delta", |e| next.put_delta(e, base, game, None));
                }
                net.send(conn, watching);
            } else {
                net.send(conn, own.data("state.delta", |e| next.put_delta(e, base, game, Some(id))));
            }
            session.synced = next.id;
        }
        std::mem::swap(&mut self.frame, next);
    }
}

impl Session {
    fn conn(&self) -> Option<usize> {
        if let Link::Online(conn) = self.link { Some(conn) } else { None }
    }

    fn has_token(&self, token: &str) -> bool {
        !matches!(self.link, Link::Reserved { .. }) && self.token.as_str() == token
    }
}

impl Link {
    fn until(&self) -> i64 {
        match self {
            Self::Reserved { until, .. } | Self::Dropped { until } => *until,
            Self::Online(_) => NEVER,
        }
    }
}

fn send_error(cx: &mut Context, conn: usize, error: &GameError) {
    let message = cx.desk.own.data("error", |e| {
        e.field("code", error.code);
        e.field("message", error.message);
    });
    cx.net.send(conn, message);
}

/// Nine letters, digits, `-` or `_`: 54 random bits, like the ids of Colyseus.
pub fn short_id() -> Id {
    Id::new(&rng::session_id().map(|byte| char::from(BASE64URL[usize::from(byte & 63)])).iter().collect::<String>())
}
