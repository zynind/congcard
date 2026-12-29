//! The event loop: one thread that accepts connections, routes requests and wakes rooms.

use crate::config::Config;
use crate::engine::{Game, persist};
use crate::http::{self, JSON, Reply, Request, TEXT};
use crate::net::{Kind, Net, Received};
use crate::rng;
use crate::room::{Bucket, Context, Desk, Refusal, Room, short_id};
use crate::settings::{Input, Settings};
use crate::store::{Keeper, Store};
use crate::types::*;
use crate::wire::{Value, json_string, parse_json};
use crate::ws::{self, close, protocol};
use mio::net::{TcpListener, UnixStream};
use mio::{Events, Interest, Poll, Token, Waker};
use std::cmp::Reverse;
use std::collections::{BinaryHeap, HashMap};
use std::io::{self, Read, Write};
use std::net::{Ipv4Addr, Ipv6Addr, SocketAddr};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const LISTENER: Token = Token(usize::MAX - 1);
const SIGNAL: Token = Token(usize::MAX - 2);
const HANDOVER: Token = Token(usize::MAX - 3);
/// Holds an unfinished message of the largest size and leaves room to read more.
const BUFFER: usize = 2 * ws::MAX_MESSAGE;
/// A connection that has more to say than this waits for the others.
const READS_PER_TURN: usize = 8;
const SWEEP_MS: i64 = 1_000;
const SHUTDOWN_MS: i64 = 1_000;
const SAVE_MS: i64 = 1_000;
const RATE_WINDOW_MS: i64 = 60_000;
const CREATE_LIMIT: u32 = 20;
const RESOLVE_LIMIT: u32 = 180;
const ROOM_CODE_LETTERS: &[u8; 32] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

pub struct Server {
    config: Config,
    clock: Clock,
    poll: Poll,
    listener: Option<TcpListener>,
    /// Clients are waiting that could not be accepted, for example because all file descriptors are taken.
    accepts_later: bool,
    signals: UnixStream,
    cx: Context,
    rooms: HashMap<Id, Room>,
    codes: HashMap<String, Id>,
    /// Requests per route and address.
    limits: HashMap<(&'static str, String), Bucket>,
    limits_swept: i64,
    timers: BinaryHeap<Reverse<(i64, Id)>>,
    /// Connections that were interrupted with bytes left to read.
    unread: Vec<usize>,
    buffer: Vec<u8>,
    swept: i64,
    process: Id,
    started: i64,
    stops_at: Option<i64>,
    store: Option<Store>,
    keeper: Option<Keeper>,
    /// Every room as it was when nothing was under way in it.
    saved: HashMap<Id, Vec<u8>>,
    saves_at: i64,
}

/// Milliseconds since 1970 according to the system, whose clock may be set at any time.
fn system_time() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map_or(0, |time| time.as_millis() as i64)
}

/// The same time without the jumps, which would end or prolong everything that waits.
struct Clock {
    start: Instant,
    start_time: i64,
}

impl Clock {
    fn now(&self) -> i64 {
        self.start_time + self.start.elapsed().as_millis() as i64
    }
}

impl Server {
    pub fn bind(config: Config) -> io::Result<Self> {
        let poll = Poll::new()?;
        // The IPv6 address also takes IPv4 connections, unless the machine has no IPv6.
        let any = [SocketAddr::from((Ipv6Addr::UNSPECIFIED, config.port)), (Ipv4Addr::UNSPECIFIED, config.port).into()];
        let mut listener = TcpListener::bind(any[0]).or_else(|_| TcpListener::bind(any[1]))?;
        poll.registry().register(&mut listener, LISTENER, Interest::READABLE)?;

        let (mut signals, sender) = UnixStream::pair()?;
        poll.registry().register(&mut signals, SIGNAL, Interest::READABLE)?;
        let sender = std::os::unix::net::UnixStream::from(std::os::fd::OwnedFd::from(sender));
        for signal in [signal_hook::consts::SIGINT, signal_hook::consts::SIGTERM] {
            signal_hook::low_level::pipe::register(signal, sender.try_clone()?)?;
        }

        let clock = Clock { start: Instant::now(), start_time: system_time() };
        let now = clock.start_time;
        let process = short_id();
        let store = Store::of(&config, process.as_str());
        let mut server = Self {
            cx: Context { net: Net::default(), now, grace_ms: config.reconnect_grace_ms, desk: Desk::default() },
            config,
            clock,
            poll,
            listener: Some(listener),
            accepts_later: false,
            signals,
            rooms: HashMap::new(),
            codes: HashMap::new(),
            limits: HashMap::new(),
            limits_swept: now,
            timers: BinaryHeap::new(),
            unread: Vec::new(),
            buffer: vec![0; BUFFER],
            swept: now,
            process,
            started: now,
            stops_at: None,
            store,
            keeper: None,
            saved: HashMap::new(),
            saves_at: now,
        };
        if let Some(store) = server.store.clone() {
            match store.take_abandoned() {
                Ok(found) => found.iter().for_each(|rooms| server.restore_rooms(rooms)),
                Err(error) => server.log_problem(&error, "state_store_failed"),
            }
            let waker = Waker::new(server.poll.registry(), HANDOVER)?;
            server.keeper = Some(Keeper::start(store, waker)?);
        }
        Ok(server)
    }

    fn log_problem(&self, error: &io::Error, message: &str) {
        self.log(40, &format!("\"error\":{},", json_string(&error.to_string())), message);
    }

    fn receive_rooms(&mut self, found: io::Result<Vec<u8>>) {
        match found {
            Ok(rooms) => self.restore_rooms(&rooms),
            Err(error) => self.log_problem(&error, "state_store_failed"),
        }
    }

    fn restore_rooms(&mut self, rooms: &[u8]) {
        let now = self.cx.now;
        let keep_until = now + self.config.reconnect_grace_ms.max(60_000);
        match persist::decode(rooms, now) {
            Ok(restored) => {
                let mut count = 0;
                for (id, game) in restored {
                    // People may already play in a new room with the same code.
                    if self.rooms.contains_key(&id) || self.codes.contains_key(&game.code) {
                        self.log(40, "", "room_not_restored");
                        continue;
                    }
                    let code = game.code.clone();
                    let mut room = Room::restored(game, keep_until);
                    room.scheduled = room.due();
                    self.timers.push(Reverse((room.scheduled, id)));
                    self.codes.insert(code, id);
                    self.rooms.insert(id, room);
                    count += 1;
                }
                self.saves_at = now;
                self.log(30, &format!("\"rooms\":{count},"), "restored_rooms");
            }
            Err(error) => self.log_problem(&error, "state_restore_failed"),
        }
    }

    /// Notes every room that has changed, and tells whether there was one.
    fn note_rooms(&mut self) -> bool {
        let (rooms, before) = (&self.rooms, self.saved.len());
        self.saved.retain(|id, _| rooms.get(id).is_some_and(|room| persist::is_worth_saving(room.game())));
        let mut has_changed = self.saved.len() != before;
        for (id, room) in rooms.iter().filter(|(_, room)| persist::is_worth_saving(room.game())) {
            if let Some(bytes) = persist::encode_room(*id, room.game())
                && self.saved.get(id) != Some(&bytes)
            {
                self.saved.insert(*id, bytes);
                has_changed = true;
            }
        }
        has_changed
    }

    fn saved_rooms(&self) -> Option<Vec<u8>> {
        (!self.saved.is_empty()).then(|| persist::encode(self.cx.now, self.saved.values()))
    }

    /// The host may end this server at any time without a word.
    fn save_rooms(&mut self) {
        self.saves_at = self.cx.now + SAVE_MS;
        if self.keeper.is_some() && self.note_rooms() {
            let rooms = self.saved_rooms();
            self.keeper.as_ref().expect("just checked").save(rooms);
        }
    }

    /// Leaves the rooms to the next server.
    fn leave_rooms(&mut self) {
        for found in self.keeper.take().map(Keeper::finish).unwrap_or_default() {
            self.receive_rooms(found);
        }
        if self.store.is_none() {
            return;
        }
        for room in self.rooms.values_mut() {
            let game = room.game_mut();
            game.now = self.cx.now;
            persist::settle(game);
        }
        self.note_rooms();
        let rooms = self.saved_rooms();
        let Some(store) = &self.store else { return };
        match store.leave(rooms.as_deref()) {
            Ok(()) => self.log(30, &format!("\"rooms\":{},", self.saved.len()), "saved_rooms"),
            Err(error) => self.log_problem(&error, "state_save_failed"),
        }
    }

    pub fn run(mut self) -> io::Result<()> {
        let fields = format!(
            "\"port\":{},\"nodeEnv\":{},\"transport\":\"rust\",\"randomizeFlipPairs\":{},",
            self.config.port,
            json_string(&self.config.env),
            self.config.randomize_flip_pairs
        );
        self.log(30, &fields, "congcard_server_ready");

        let mut events = Events::with_capacity(256);
        loop {
            match self.poll.poll(&mut events, self.timeout()) {
                Err(error) if error.kind() != io::ErrorKind::Interrupted => return Err(error),
                _ => {}
            }
            self.cx.now = self.clock.now();
            for key in std::mem::take(&mut self.unread) {
                self.read(key, true);
            }
            for event in &events {
                match event.token() {
                    LISTENER => self.accept(),
                    SIGNAL => self.stop(),
                    HANDOVER => {
                        while let Some(found) = self.keeper.as_ref().and_then(Keeper::next) {
                            self.receive_rooms(found);
                        }
                    }
                    Token(key) => {
                        if event.is_writable() {
                            self.cx.net.flush(key);
                        }
                        let has_ended = event.is_read_closed() || event.is_error();
                        // Those that are unread have had their turn.
                        if (event.is_readable() || has_ended) && !self.unread.contains(&key) {
                            self.read(key, has_ended);
                        }
                    }
                }
            }
            self.run_timers();
            self.remove_broken();
            if self.cx.now >= self.saves_at {
                self.save_rooms();
            }
            if self.stops_at.is_some_and(|time| self.cx.now >= time || self.cx.net.conns.is_empty()) {
                return Ok(());
            }
        }
    }

    fn log(&self, level: u32, fields: &str, message: &str) {
        if level >= self.config.log_level {
            // Nobody may be reading the log any more; the games go on.
            let _ = writeln!(
                io::stdout(),
                "{{\"level\":{level},\"time\":{},\"pid\":{},{fields}\"msg\":\"{message}\"}}",
                system_time(),
                std::process::id()
            );
        }
    }

    // ----- Time -----

    fn timeout(&self) -> Option<Duration> {
        if !self.unread.is_empty() {
            return Some(Duration::ZERO);
        }
        let room = self.timers.peek().map(|Reverse((due, _))| *due);
        let sweep = (self.accepts_later || !self.cx.net.conns.is_empty()).then_some(self.swept + SWEEP_MS);
        let has_rooms = !self.rooms.is_empty() || !self.saved.is_empty();
        let save = (self.keeper.is_some() && has_rooms).then_some(self.saves_at);
        let next = room.into_iter().chain(sweep).chain(save).chain(self.stops_at).min()?;
        Some(Duration::from_millis(next.saturating_sub(self.clock.now()).max(0) as u64))
    }

    fn run_timers(&mut self) {
        let now = self.cx.now;
        if now - self.swept >= SWEEP_MS || now < self.swept {
            self.swept = now;
            self.cx.net.sweep(now);
            if self.accepts_later {
                self.accept();
            }
        }
        while let Some(Reverse((due, id))) = self.timers.peek().copied()
            && due <= now
        {
            self.timers.pop();
            // A room that planned an earlier time in between has already been called.
            if self.rooms.get(&id).is_some_and(|room| room.scheduled == due) {
                self.rooms.get_mut(&id).expect("just found").scheduled = i64::MAX;
                self.in_room(id, Room::run_due);
            }
        }
    }

    /// Runs something in a room and then plans its next timer, or removes the room when everybody is gone.
    fn in_room<T>(&mut self, id: Id, run: impl FnOnce(&mut Room, &mut Context) -> T) -> Option<T> {
        let room = self.rooms.get_mut(&id)?;
        let cx = &mut self.cx;
        room.set_time(cx.now);
        // A mistake in one game must not end all the others.
        let result = catch_unwind(AssertUnwindSafe(|| run(room, cx))).ok();
        if result.is_none() {
            for conn in room.conns() {
                cx.net.close(conn, close::WITH_ERROR, cx.now);
            }
        }
        if result.is_none() || room.is_over(cx.now) {
            self.codes.remove(room.code());
            self.rooms.remove(&id);
        } else if room.due() < room.scheduled {
            room.scheduled = room.due();
            self.timers.push(Reverse((room.scheduled, id)));
        }
        if result.is_none() {
            self.log(50, "", "room_crashed");
        }
        result
    }

    fn stop(&mut self) {
        let mut byte = [0; 16];
        let _ = self.signals.read(&mut byte);
        if self.stops_at.is_some() {
            return;
        }
        self.log(30, "", "shutting_down");
        self.leave_rooms();
        self.stops_at = Some(self.cx.now + SHUTDOWN_MS);
        self.listener = None;
        let open: Vec<(usize, bool)> =
            self.cx.net.conns.iter().map(|(key, conn)| (key, matches!(conn.kind, Kind::Http))).collect();
        for (key, is_http) in open {
            if is_http {
                self.cx.net.finish(key, self.cx.now);
            } else {
                self.cx.net.close(key, close::SERVER_SHUTDOWN, self.cx.now);
            }
        }
    }

    // ----- Connections -----

    fn accept(&mut self) {
        while let Some(listener) = &self.listener {
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => {
                    self.accepts_later = error.kind() != io::ErrorKind::WouldBlock;
                    return;
                }
            };
            let _ = stream.set_nodelay(true);
            let entry = self.cx.net.conns.vacant_key();
            if self.poll.registry().register(&mut stream, Token(entry), Interest::READABLE | Interest::WRITABLE).is_ok()
            {
                self.cx.net.open(stream, self.cx.now);
            }
        }
    }

    fn remove_broken(&mut self) {
        while let Some(key) = self.cx.net.broken.pop() {
            self.detach(key, false);
            if let Some(mut conn) = self.cx.net.conns.try_remove(key) {
                let _ = self.poll.registry().deregister(&mut conn.stream);
            }
        }
    }

    /// Tells the room that a connection is over.
    fn detach(&mut self, key: usize, on_purpose: bool) {
        if let Some(conn) = self.cx.net.conns.get(key)
            && let Kind::Seat(room) = conn.kind
        {
            self.in_room(room, |room, cx| room.disconnect(cx, key, on_purpose));
        }
    }

    /// A buffer that does not fill up has emptied the socket, and new bytes cause a new event.
    /// Only the end of a connection takes another read to see.
    fn read(&mut self, key: usize, to_the_end: bool) {
        for _ in 0..READS_PER_TURN {
            let Some(conn) = self.cx.net.conns.get_mut(key) else { return };
            let kept = conn.input.len();
            let size = match conn.read(&mut self.buffer[kept..]) {
                Received::Bytes(count) => kept + count,
                Received::Nothing => return,
                Received::End => return self.cx.net.fail(key),
            };
            self.buffer[..kept].copy_from_slice(&conn.input);
            conn.input.clear();
            // A probe has its time from the start, whatever it sends.
            if conn.is_open() && !matches!(conn.kind, Kind::Probe) {
                conn.seen = self.cx.now;
            }

            let mut buffer = std::mem::take(&mut self.buffer);
            let used = self.consume(key, &mut buffer[..size]);
            if let Some(conn) = self.cx.net.conns.get_mut(key) {
                conn.input.extend_from_slice(&buffer[used..size]);
            }
            self.buffer = buffer;
            if size < BUFFER && !to_the_end {
                return;
            }
        }
        self.unread.push(key);
    }

    /// Handles everything that has arrived completely and returns its size.
    fn consume(&mut self, key: usize, bytes: &mut [u8]) -> usize {
        let mut used = 0;
        self.cx.net.cork(key, true);
        while used < bytes.len() {
            let conn = &self.cx.net.conns[key];
            if !conn.is_open() {
                used = bytes.len();
                break;
            }
            let size = match conn.kind {
                Kind::Http => self.request(key, &bytes[used..]),
                Kind::Seat(_) | Kind::Probe => self.frame(key, &mut bytes[used..]),
                Kind::Closing => bytes.len(),
            };
            if size == 0 {
                break;
            }
            used += size;
        }
        self.cx.net.cork(key, false);
        used
    }

    // ----- WebSocket -----

    fn frame(&mut self, key: usize, bytes: &mut [u8]) -> usize {
        let left = bytes.len();
        let frame = match ws::read_frame(bytes) {
            Ok(Some(frame)) => frame,
            Ok(None) => return 0,
            Err(code) => {
                self.refuse(key, code);
                return left;
            }
        };
        let size = frame.size;
        if frame.is_control() {
            match frame.opcode {
                ws::PING => self.cx.net.send_with(key, |message| message.control(ws::PONG, frame.payload)),
                ws::CLOSE => {
                    let code = frame.payload.first_chunk().map_or(close::NORMAL, |code| u16::from_be_bytes(*code));
                    self.detach(key, code == close::CONSENTED);
                    self.cx.net.close(key, code, self.cx.now);
                }
                _ => {}
            }
            return size;
        }

        let parts = &mut self.cx.net.conns[key].parts;
        match (parts.take(), frame.opcode, frame.is_last) {
            (None, 1.., true) => self.message(key, frame.payload),
            (None, 1.., false) => *parts = Some(frame.payload.to_vec()),
            (Some(whole), 0, _) if whole.len() + frame.payload.len() > ws::MAX_MESSAGE => {
                self.refuse(key, close::TOO_BIG)
            }
            (Some(mut whole), 0, is_last) => {
                whole.extend_from_slice(frame.payload);
                if is_last {
                    self.message(key, &whole);
                } else {
                    *parts = Some(whole);
                }
            }
            _ => self.refuse(key, close::PROTOCOL_ERROR),
        }
        size
    }

    fn message(&mut self, key: usize, bytes: &[u8]) {
        match self.cx.net.conns[key].kind {
            Kind::Seat(room) => drop(self.in_room(room, |room, cx| room.receive(cx, key, bytes))),
            _ => self.cx.net.send_with(key, |message| message.byte(protocol::PING)),
        }
    }

    /// Closes a socket that does not follow the protocol.
    fn refuse(&mut self, key: usize, code: u16) {
        self.detach(key, false);
        self.cx.net.close(key, code, self.cx.now);
    }

    fn upgrade(&mut self, key: usize, request: &Request, accept: &str) {
        let head = format!(
            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {}\r\n\r\n",
            ws::accept_key(accept)
        );
        self.cx.net.send(key, head.as_bytes());

        let session = http::query(request.query, "sessionId");
        let token = http::query(request.query, "reconnectionToken");
        // The path is /{process}/{room}.
        let mut parts = request.path.rsplit('/');
        let room =
            parts.next().filter(|room| !room.is_empty() && parts.next().is_some_and(|process| !process.is_empty()));
        let conn = &mut self.cx.net.conns[key];
        if session.is_none() && room.is_none() {
            conn.kind = Kind::Probe;
            return;
        }
        let (room, session) = (Id::new(room.unwrap_or("")), Id::new(session.unwrap_or("")));
        conn.kind = Kind::Seat(room);
        let result = self.in_room(room, |room, cx| room.connect(cx, key, session, token));
        let refusal = match result {
            Some(Ok(())) => return,
            Some(Err(refusal)) => refusal,
            None => Refusal { code: 524, message: "seat reservation expired." },
        };
        self.cx.net.send_with(key, |message| message.error(refusal.code, refusal.message));
        let code = if token.is_some() { close::FAILED_TO_RECONNECT } else { close::WITH_ERROR };
        self.cx.net.close(key, code, self.cx.now);
    }

    // ----- HTTP -----

    fn request(&mut self, key: usize, bytes: &[u8]) -> usize {
        let request = match http::read_request(bytes) {
            Ok(Some(request)) => request,
            Ok(None) => return 0,
            Err(status) => {
                let reply = Reply { status, content_type: JSON, body: String::new() };
                self.cx.net.send(key, reply.render(system_time(), None, false, true).as_bytes());
                self.cx.net.finish(key, self.cx.now);
                return bytes.len();
            }
        };

        let origins = &self.config.origins;
        let is_allowed = request.origin.is_none_or(|origin| origins.iter().any(|item| item == origin || item == "*"));
        let (reply, cors) = if !is_allowed {
            (Reply::error(403, "origin_not_allowed", "Origin is not allowed."), None)
        } else {
            if let (Some(accept), "GET") = (request.upgrade, request.method) {
                self.upgrade(key, &request, accept);
                return request.size;
            }
            (self.route(key, &request), Some(request.origin))
        };
        let text = reply.render(system_time(), cors, request.keep_alive, request.method != "HEAD");
        self.cx.net.send(key, text.as_bytes());
        if !request.keep_alive {
            self.cx.net.finish(key, self.cx.now);
        }
        request.size
    }

    fn route(&mut self, key: usize, request: &Request) -> Reply {
        let path = request.path;
        match request.method {
            "OPTIONS" => Reply { status: 204, content_type: JSON, body: String::new() },
            // Some hosts check whether this path answers.
            "GET" if path == "/" => Reply { status: 200, content_type: TEXT, body: "CongCard".to_owned() },
            "GET" if path == "/healthz" => {
                let uptime = (self.cx.now - self.started).max(0) / 1000;
                let (version, rooms) = (env!("CARGO_PKG_VERSION"), self.codes.len());
                Reply::json(
                    200,
                    format!("{{\"ok\":true,\"version\":\"{version}\",\"uptimeSec\":{uptime},\"rooms\":{rooms}}}"),
                )
            }
            "GET" => match path.strip_prefix("/rooms/").filter(|code| !code.contains('/')) {
                Some(_) if !self.allows(key, request, "resolve", RESOLVE_LIMIT) => too_many(),
                Some(code) => self.resolve(code),
                None => Reply::not_found(),
            },
            "POST" if path == "/rooms" => {
                if self.allows(key, request, "create", CREATE_LIMIT) {
                    self.create(request)
                } else {
                    too_many()
                }
            }
            "POST" => match path.strip_prefix("/matchmake/").and_then(|path| path.split_once('/')) {
                Some((method, room)) if !room.is_empty() && !room.contains('/') => {
                    self.matchmake(method, room, request)
                }
                _ => Reply::not_found(),
            },
            _ => Reply::not_found(),
        }
    }

    fn allows(&mut self, key: usize, request: &Request, route: &'static str, limit: u32) -> bool {
        let now = self.cx.now;
        if now - self.limits_swept >= RATE_WINDOW_MS {
            self.limits_swept = now;
            self.limits.retain(|_, bucket| now < bucket.resets);
        }
        let address = || self.cx.net.conns[key].stream.peer_addr().map(|peer| peer.ip().to_canonical().to_string());
        let client = request.client.map_or_else(|| address().unwrap_or_default(), str::to_owned);
        self.limits.entry((route, client)).or_default().take(now, limit, RATE_WINDOW_MS)
    }

    fn create(&mut self, request: &Request) -> Reply {
        let Some(body) = &request.body else {
            return Reply::error(413, "payload_too_large", "Request payload is too large.");
        };
        let Some(body) = read_json(body) else {
            return Reply::error(400, "invalid_json", "Request body must be valid JSON.");
        };
        if self.codes.len() >= self.config.max_rooms {
            return Reply::error(503, "room_limit", "The server is at room capacity.");
        }
        let Some(settings) = self.room_settings(&body) else {
            self.log(50, "", "room_create_failed");
            return Reply::error(400, "room_create_failed", "Room could not be created.");
        };

        let code = loop {
            let letters = rng::session_id().map(|byte| char::from(ROOM_CODE_LETTERS[usize::from(byte & 31)]));
            let code: String = letters[..6].iter().collect();
            if !self.codes.contains_key(&code) {
                break code;
            }
        };
        let id = short_id();
        let game = Game::new(code.clone(), settings, self.config.randomize_flip_pairs);
        self.rooms.insert(id, Room::new(game, self.cx.now));
        self.in_room(id, |_, _| ());
        let reply = Reply::json(201, format!("{{\"code\":\"{code}\",\"roomId\":\"{id}\"}}"));
        self.codes.insert(code, id);
        reply
    }

    fn room_settings(&self, body: &Value) -> Option<Settings> {
        let given = match body {
            Value::Nil => Input::default(),
            Value::Map(_) => match body.get("settings") {
                Some(settings) => Input::parse(settings)?,
                None => Input::default(),
            },
            _ => return None,
        };
        // The configured default may lie outside of what a room accepts.
        let turn_timeout = given.turn_timeout.unwrap_or(self.config.turn_timeout);
        (15..=60).contains(&turn_timeout).then(|| Settings::merge(Input { turn_timeout: Some(turn_timeout), ..given }))
    }

    fn resolve(&self, code: &str) -> Reply {
        let code = http::percent_decode(code).map(|code| crate::chat::trim(&code).to_uppercase());
        let is_code = |code: &String| code.len() == 6 && code.bytes().all(|letter| ROOM_CODE_LETTERS.contains(&letter));
        let Some(code) = code.filter(is_code) else {
            return Reply::error(400, "invalid_room_code", "Room code is invalid.");
        };
        match self.codes.get(&code) {
            Some(id) => Reply::json(200, format!("{{\"code\":\"{code}\",\"roomId\":\"{id}\"}}")),
            None => Reply::error(404, "room_not_found", "Room was not found."),
        }
    }

    fn matchmake(&mut self, method: &str, room: &str, request: &Request) -> Reply {
        let Some(options) = request.body.as_ref().and_then(|body| read_json(body)) else {
            return Reply {
                status: 400,
                content_type: "application/json",
                body: "{\"message\":\"Invalid JSON in request body\",\"code\":\"BAD_REQUEST\"}".to_owned(),
            };
        };
        let id = Id::new(room);
        let now = self.cx.now;
        let seat = match method {
            "joinById" => match self.in_room(id, |room, _| room.reserve(options, now)) {
                None => Err((522, format!("room \"{room}\" not found"))),
                Some(None) => Err((522, format!("room \"{room}\" is locked"))),
                Some(Some(session)) => Ok(session),
            },
            "reconnect" => match options.get("reconnectionToken").and_then(Value::as_str) {
                None if self.rooms.contains_key(&id) => {
                    Err((523, "'reconnectionToken' must be provided for reconnection.".to_owned()))
                }
                token => match self.in_room(id, |room, cx| room.resume(cx, token.unwrap_or(""))) {
                    None => Err((522, format!("room \"{room}\" has been disposed."))),
                    Some(None) => Err((524, "reconnection token invalid or expired.".to_owned())),
                    Some(Some(session)) => Ok(session),
                },
            },
            _ => Err((520, format!("invalid method \"{method}\""))),
        };
        let (status, body) = match seat {
            Ok(session) => {
                let process = self.process;
                let seat = format!("\"sessionId\":\"{session}\",\"roomId\":\"{id}\",\"processId\":\"{process}\"");
                (200, format!("{{\"name\":\"game\",{seat}}}"))
            }
            Err((code, message)) => (code, format!("{{\"code\":{code},\"error\":{}}}", json_string(&message))),
        };
        Reply { status, content_type: "application/json", body }
    }
}

fn too_many() -> Reply {
    Reply::error(429, "rate_limited", "Too many requests. Try again shortly.")
}

/// No body counts as an empty object.
fn read_json(body: &[u8]) -> Option<Value> {
    if body.is_empty() { Some(Value::Map(Vec::new())) } else { parse_json(&String::from_utf8_lossy(body)) }
}
