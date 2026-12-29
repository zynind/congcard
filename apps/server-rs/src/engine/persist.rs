//! Saves and restores active rooms across server restarts via a local file (`STATE_FILE`) or Redis (`REDIS_URL`).

use super::*;
use crate::config::Config;
use crate::settings::Input;
use crate::wire::Dec;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const MAGIC: &[u8; 4] = b"CCST";
const VERSION: u16 = 1;
const MAX_VEC: usize = 10_000;
const REDIS_KEY: &str = "congcard:state:v1";
const REDIS_TTL_SEC: &str = "300";
const REDIS_TIMEOUT: Duration = Duration::from_secs(2);
/// A host may start the new server first and end the old one, which then saves its rooms, minutes later.
const WATCH_FOR: Duration = Duration::from_secs(300);
const WATCH_EVERY: Duration = Duration::from_secs(1);

/// Where rooms wait between two servers. Whoever takes them removes them.
#[derive(Clone)]
pub enum Store {
    Redis(String),
    File(String),
}

impl Store {
    pub fn of(config: &Config) -> Option<Self> {
        let redis = config.redis_url.clone().map(Self::Redis);
        redis.or_else(|| config.state_file.clone().map(Self::File))
    }

    pub fn take(&self) -> io::Result<Option<Vec<u8>>> {
        match self {
            Self::Redis(url) => redis_take(url),
            Self::File(path) => {
                // Moved away first, so that a file saved in the meantime is not removed unread.
                let taken = format!("{path}.taken");
                match fs::rename(path, &taken) {
                    Ok(()) => {
                        let bytes = fs::read(&taken);
                        let _ = fs::remove_file(&taken);
                        bytes.map(Some)
                    }
                    Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
                    Err(error) => Err(error),
                }
            }
        }
    }

    fn put(&self, bytes: &[u8]) -> io::Result<()> {
        match self {
            Self::Redis(url) => redis_set(url, bytes),
            Self::File(path) => {
                let tmp = format!("{path}.tmp");
                fs::write(&tmp, bytes)?;
                fs::rename(&tmp, path)
            }
        }
    }
}

/// Looks for the rooms of a server that ends after this one has started, without holding up the games.
pub struct Watch {
    stop: Sender<()>,
    found: Receiver<io::Result<Vec<u8>>>,
    thread: JoinHandle<()>,
}

impl Watch {
    pub fn start(store: Store, waker: mio::Waker) -> io::Result<Self> {
        let (stop, stopped) = channel();
        let (send, found) = channel();
        let thread = thread::Builder::new().spawn(move || {
            let started = Instant::now();
            let mut last_error = String::new();
            while started.elapsed() < WATCH_FOR && stopped.recv_timeout(WATCH_EVERY) == Err(RecvTimeoutError::Timeout) {
                let error = match store.take() {
                    Ok(None) => String::new(),
                    Ok(Some(bytes)) => {
                        let _ = send.send(Ok(bytes));
                        let _ = waker.wake();
                        String::new()
                    }
                    Err(error) => error.to_string(),
                };
                // The same trouble is reported once, not every second.
                if !error.is_empty() && error != last_error {
                    let _ = send.send(Err(io::Error::other(error.clone())));
                    let _ = waker.wake();
                }
                last_error = error;
            }
        })?;
        Ok(Self { stop, found, thread })
    }

    pub fn next(&self) -> Option<io::Result<Vec<u8>>> {
        self.found.try_recv().ok()
    }

    /// Ends the search and returns what it has already taken. After this the rooms of this server can be saved.
    pub fn finish(self) -> Vec<io::Result<Vec<u8>>> {
        drop(self.stop);
        let _ = self.thread.join();
        self.found.try_iter().collect()
    }
}

pub fn save(store: &Store, now: i64, rooms: &mut [(Id, &mut Game)]) -> io::Result<usize> {
    for (_, game) in rooms.iter_mut() {
        game.now = now;
        settle_for_save(game);
    }
    let active: Vec<(Id, &Game)> = rooms
        .iter()
        .filter(|(_, game)| game.players.iter().any(|player| !player.is_bot) && game.phase != Phase::Dealing)
        .map(|(id, game)| (*id, &**game))
        .collect();
    // Nothing must not replace rooms that still wait for a server.
    if !active.is_empty() {
        store.put(&encode_snapshot(now, &active))?;
    }
    Ok(active.len())
}

pub fn decode(bytes: &[u8], now: i64) -> io::Result<Vec<(Id, Game)>> {
    let mut head = Reader(bytes);
    let version = head.take(4).filter(|magic| *magic == MAGIC).and_then(|_| head.u16());
    let problem = match version {
        Some(version) if version != VERSION => format!("saved rooms have version {version} instead of {VERSION}"),
        _ => match decode_snapshot(bytes, now) {
            Some(rooms) => return Ok(rooms),
            None => format!("saved rooms are damaged ({} bytes)", bytes.len()),
        },
    };
    Err(io::Error::new(io::ErrorKind::InvalidData, problem))
}

/// Finishes any in-flight sub-second animation or auto-deal so the saved snapshot is clean.
fn settle_for_save(game: &mut Game) {
    for _ in 0..200 {
        if game.phase != Phase::Dealing && !game.is_busy() {
            break;
        }
        let Some(wake) = game.next_wake() else { break };
        if wake - game.now > 15_000 {
            break;
        }
        game.now = wake;
        if game.tick().is_err() {
            break;
        }
    }
}

// ----- Binary encoding -----

struct Writer(Vec<u8>);

impl Writer {
    fn u8(&mut self, value: u8) {
        self.0.push(value);
    }

    fn u16(&mut self, value: u16) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }

    fn u32(&mut self, value: u32) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }

    fn i64(&mut self, value: i64) {
        self.0.extend_from_slice(&value.to_le_bytes());
    }

    fn bool(&mut self, value: bool) {
        self.u8(u8::from(value));
    }

    fn bytes(&mut self, slice: &[u8]) {
        self.u32(slice.len() as u32);
        self.0.extend_from_slice(slice);
    }

    fn str(&mut self, text: &str) {
        self.bytes(text.as_bytes());
    }

    fn id(&mut self, id: Id) {
        self.str(id.as_str());
    }

    fn token(&mut self, token: Token) {
        self.str(token.as_str());
    }

    fn opt<T>(&mut self, value: Option<&T>, write: impl FnOnce(&mut Self, &T)) {
        match value {
            None => self.u8(0),
            Some(inner) => {
                self.u8(1);
                write(self, inner);
            }
        }
    }

    fn list<T>(&mut self, items: &[T], mut write: impl FnMut(&mut Self, &T)) {
        self.u32(items.len() as u32);
        for item in items {
            write(self, item);
        }
    }

    fn val(&mut self, value: Val) {
        match value {
            Val::Num(n) => {
                self.u8(0);
                self.u8(n);
            }
            Val::Is(special) => {
                self.u8(1);
                self.u8(special as u8);
            }
        }
    }

    fn face(&mut self, face: Face) {
        self.opt(face.color.as_ref(), |w, color| w.u8(*color as u8));
        self.val(face.value);
    }

    fn card_id(&mut self, id: CardId) {
        self.u16(id.fresh);
        match id.origin {
            Origin::Box { chaos, deck, slot } => {
                self.u8(0);
                self.bool(chaos);
                self.u16(deck);
                self.u8(slot);
            }
            Origin::ExtraSpecial { serial, value } => {
                self.u8(1);
                self.u16(serial);
                self.val(value);
            }
            Origin::ExtraNormal { serial, deck, slot } => {
                self.u8(2);
                self.u16(serial);
                self.u16(deck);
                self.u8(slot);
            }
            Origin::Flip(bytes) => {
                self.u8(3);
                self.0.extend_from_slice(&bytes);
            }
        }
    }

    fn card(&mut self, card: &Card) {
        self.card_id(card.id);
        self.u16(card.deck);
        self.face(card.face);
        self.opt(card.back.as_ref(), |w, back| {
            w.u8(back.side as u8);
            w.face(back.hidden);
            w.0.extend_from_slice(&back.tracking);
        });
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Option<&'a [u8]> {
        if self.0.len() < count {
            return None;
        }
        let (head, tail) = self.0.split_at(count);
        self.0 = tail;
        Some(head)
    }

    fn u8(&mut self) -> Option<u8> {
        Some(self.take(1)?[0])
    }

    fn u16(&mut self) -> Option<u16> {
        Some(u16::from_le_bytes(self.take(2)?.try_into().ok()?))
    }

    fn u32(&mut self) -> Option<u32> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?))
    }

    fn i64(&mut self) -> Option<i64> {
        Some(i64::from_le_bytes(self.take(8)?.try_into().ok()?))
    }

    fn bool(&mut self) -> Option<bool> {
        match self.u8()? {
            0 => Some(false),
            1 => Some(true),
            _ => None,
        }
    }

    fn bytes(&mut self) -> Option<&'a [u8]> {
        let len = self.u32()? as usize;
        self.take(len)
    }

    fn string(&mut self) -> Option<String> {
        std::str::from_utf8(self.bytes()?).ok().map(str::to_owned)
    }

    fn id(&mut self) -> Option<Id> {
        let text = std::str::from_utf8(self.bytes()?).ok()?;
        Some(Id::new(text))
    }

    fn token(&mut self) -> Option<Token> {
        let text = std::str::from_utf8(self.bytes()?).ok()?;
        Some(Token::new(text))
    }

    fn opt<T>(&mut self, read: impl FnOnce(&mut Self) -> Option<T>) -> Option<Option<T>> {
        match self.u8()? {
            0 => Some(None),
            1 => Some(Some(read(self)?)),
            _ => None,
        }
    }

    fn list<T>(&mut self, mut read: impl FnMut(&mut Self) -> Option<T>) -> Option<Vec<T>> {
        let len = self.u32()? as usize;
        if len > MAX_VEC {
            return None;
        }
        let mut out = Vec::with_capacity(len);
        for _ in 0..len {
            out.push(read(self)?);
        }
        Some(out)
    }

    fn pick<T: Copy>(&mut self, all: &[T]) -> Option<T> {
        all.get(usize::from(self.u8()?)).copied()
    }

    fn val(&mut self) -> Option<Val> {
        match self.u8()? {
            0 => Some(Val::Num(self.u8()?)),
            1 => Some(Val::Is(self.pick(Special::ALL)?)),
            _ => None,
        }
    }

    fn face(&mut self) -> Option<Face> {
        let color = self.opt(|r| r.pick(Color::ALL))?;
        let value = self.val()?;
        Some(Face { color, value })
    }

    fn card_id(&mut self) -> Option<CardId> {
        let fresh = self.u16()?;
        let origin = match self.u8()? {
            0 => Origin::Box { chaos: self.bool()?, deck: self.u16()?, slot: self.u8()? },
            1 => Origin::ExtraSpecial { serial: self.u16()?, value: self.val()? },
            2 => Origin::ExtraNormal { serial: self.u16()?, deck: self.u16()?, slot: self.u8()? },
            3 => Origin::Flip(self.take(12)?.try_into().ok()?),
            _ => return None,
        };
        Some(CardId { fresh, origin })
    }

    fn card(&mut self) -> Option<Card> {
        let id = self.card_id()?;
        let deck = self.u16()?;
        let face = self.face()?;
        let back = self.opt(|r| {
            let side = r.pick(Side::ALL)?;
            let hidden = r.face()?;
            let tracking: [u8; 12] = r.take(12)?.try_into().ok()?;
            Some(Back { side, hidden, tracking })
        })?;
        Some(Card { id, deck, face, back })
    }
}

fn encode_snapshot(saved_at: i64, rooms: &[(Id, &Game)]) -> Vec<u8> {
    let mut w = Writer(Vec::with_capacity(4096));
    w.0.extend_from_slice(MAGIC);
    w.u16(VERSION);
    w.i64(saved_at);
    w.u32(rooms.len() as u32);
    for (id, game) in rooms {
        w.id(*id);
        write_game(&mut w, game);
    }
    w.0
}

fn decode_snapshot(bytes: &[u8], now: i64) -> Option<Vec<(Id, Game)>> {
    let mut r = Reader(bytes);
    if r.take(4)? != MAGIC || r.u16()? != VERSION {
        return None;
    }
    let saved_at = r.i64()?;
    let shift = (now - saved_at).max(0);
    let count = r.u32()? as usize;
    if count > MAX_VEC {
        return None;
    }
    let mut rooms = Vec::with_capacity(count);
    for _ in 0..count {
        let id = r.id()?;
        let game = read_game(&mut r, now, shift)?;
        rooms.push((id, game));
    }
    Some(rooms)
}

fn write_game(w: &mut Writer, game: &Game) {
    w.str(&game.code);
    w.u8(game.phase as u8);
    w.bytes(&game.settings_wire);
    w.opt(game.max_players_before_teams.as_ref(), |w, value| w.u32(*value));
    w.bool(game.randomize_flip_pairs);
    w.list(&game.players, |w, player| {
        w.id(player.id);
        w.str(&player.nickname);
        w.u8(player.avatar as u8);
        w.u32(player.seat);
        w.u32(player.score);
        w.bool(player.away);
        w.bool(player.is_host);
        w.bool(player.ready);
        w.bool(player.called_one);
        w.bool(player.is_bot);
        w.bool(player.busted);
        w.u32(player.missed_turns);
        w.u32(player.rank);
        w.opt(player.team.as_ref(), |w, team| w.u32(*team));
        w.list(&player.hand, Writer::card);
        w.opt(player.drawn.as_ref(), |w, id| w.card_id(*id));
        w.token(player.token);
    });
    w.list(&game.draw_pile, Writer::card);
    w.list(&game.discard, Writer::card);
    w.opt(game.active_color.as_ref(), |w, color| w.u8(*color as u8));
    w.bool(game.clockwise);
    w.u32(game.current_seat);
    w.opt(game.turn_deadline.as_ref(), |w, deadline| w.i64(*deadline));
    w.opt(game.challenge.as_ref(), |w, challenge| {
        w.val(challenge.kind);
        w.id(challenge.offender);
        w.id(challenge.challenger);
        w.u8(challenge.color as u8);
        w.u32(challenge.amount);
        w.bool(challenge.guilty);
    });
    w.opt(game.stack.as_ref(), |w, stack| {
        w.val(stack.kind);
        w.id(stack.target);
        w.u32(stack.total);
        w.opt(stack.color.as_ref(), |w, color| w.u8(*color as u8));
        w.opt(stack.challenge.as_ref(), |w, (offender, color)| {
            w.id(*offender);
            w.u8(*color as u8);
        });
        w.bool(stack.answered);
        w.opt(stack.winner.as_ref(), |w, winner| w.id(*winner));
    });
    w.opt(game.flip_side.as_ref(), |w, side| w.u8(*side as u8));
    w.u32(game.round);
    w.u32(game.seq);
    w.opt(game.round_winner.as_ref(), |w, winner| w.id(*winner));
    w.opt(game.game_winner.as_ref(), |w, winner| w.id(*winner));
    w.list(&game.placements, |w, placement| {
        w.id(placement.player);
        w.u32(placement.rank);
        w.i64(placement.finished);
        w.bool(placement.is_loser);
    });
    w.opt(game.round_score.as_ref(), |w, score| {
        w.id(score.winner);
        w.opt(score.team.as_ref(), |w, team| w.u32(*team));
        w.u32(score.total);
        w.bool(score.is_game_end);
        w.list(&score.players, |w, hand| {
            w.id(hand.player);
            w.u32(hand.cards as u32);
            w.u32(hand.numbers);
            w.u32(hand.actions);
            w.u32(hand.wilds);
        });
    });
}

fn read_game(r: &mut Reader<'_>, now: i64, shift: i64) -> Option<Game> {
    let code = r.string()?;
    let phase = r.pick(Phase::ALL)?;
    let settings_bytes = r.bytes()?;
    let settings_value = Dec::new(settings_bytes).value()?;
    let settings = Settings::merge(Input::parse(&settings_value)?);
    let max_players_before_teams = r.opt(Reader::u32)?;
    let randomize_flip_pairs = r.bool()?;
    let players = r.list(|r| {
        let id = r.id()?;
        let nickname: Rc<str> = r.string()?.into();
        let avatar = r.pick(Avatar::ALL)?;
        let seat = r.u32()?;
        let score = r.u32()?;
        let away = r.bool()?;
        let is_host = r.bool()?;
        let ready = r.bool()?;
        let called_one = r.bool()?;
        let is_bot = r.bool()?;
        let busted = r.bool()?;
        let missed_turns = r.u32()?;
        let rank = r.u32()?;
        let team = r.opt(Reader::u32)?;
        let hand = r.list(Reader::card)?;
        let drawn = r.opt(Reader::card_id)?;
        let token = r.token()?;
        Some(Player {
            id,
            nickname,
            avatar,
            seat,
            score,
            connected: is_bot,
            away,
            is_host,
            ready,
            called_one,
            auto_play: false,
            is_bot,
            busted,
            missed_turns,
            rank,
            ping: 0,
            team,
            hand,
            drawn,
            token,
        })
    })?;
    let draw_pile = r.list(Reader::card)?;
    let discard = r.list(Reader::card)?;
    let active_color = r.opt(|r| r.pick(Color::ALL))?;
    let clockwise = r.bool()?;
    let current_seat = r.u32()?;
    let turn_deadline = r.opt(Reader::i64)?.map(|deadline| deadline + shift);
    let challenge = r.opt(|r| {
        Some(Challenge {
            kind: r.val()?,
            offender: r.id()?,
            challenger: r.id()?,
            color: r.pick(Color::ALL)?,
            amount: r.u32()?,
            guilty: r.bool()?,
        })
    })?;
    let stack = r.opt(|r| {
        Some(Stack {
            kind: r.val()?,
            target: r.id()?,
            total: r.u32()?,
            color: r.opt(|r| r.pick(Color::ALL))?,
            challenge: r.opt(|r| Some((r.id()?, r.pick(Color::ALL)?)))?,
            answered: r.bool()?,
            winner: r.opt(Reader::id)?,
        })
    })?;
    let flip_side = r.opt(|r| r.pick(Side::ALL))?;
    let round = r.u32()?;
    let seq = r.u32()?;
    let round_winner = r.opt(Reader::id)?;
    let game_winner = r.opt(Reader::id)?;
    let placements = r.list(|r| {
        Some(Placement { player: r.id()?, rank: r.u32()?, finished: r.i64()? + shift, is_loser: r.bool()? })
    })?;
    let round_score = r.opt(|r| {
        let winner = r.id()?;
        let team = r.opt(Reader::u32)?;
        let total = r.u32()?;
        let is_game_end = r.bool()?;
        let players = r.list(|r| {
            Some(HandScore {
                player: r.id()?,
                cards: r.u32()? as usize,
                numbers: r.u32()?,
                actions: r.u32()?,
                wilds: r.u32()?,
            })
        })?;
        Some(RoundScore { winner, team, total, is_game_end, players })
    })?;

    let mut game = Game::new(code, settings, randomize_flip_pairs);
    game.now = now;
    game.phase = phase;
    game.max_players_before_teams = max_players_before_teams;
    game.players = players;
    game.draw_pile = draw_pile;
    game.discard = discard;
    game.active_color = active_color;
    game.clockwise = clockwise;
    game.current_seat = current_seat;
    game.turn_deadline = turn_deadline;
    game.challenge = challenge;
    game.stack = stack;
    game.flip_side = flip_side;
    game.round = round;
    game.seq = seq;
    game.round_winner = round_winner;
    game.game_winner = game_winner;
    game.placements = placements;
    game.round_score = round_score;
    let _ = game.sync_pause();
    Some(game)
}

// ----- Zero-dependency RESP2 Redis client -----

struct RedisEndpoint {
    host: String,
    port: u16,
    user: Option<String>,
    password: Option<String>,
    db: Option<String>,
}

fn parse_redis_url(raw: &str) -> io::Result<RedisEndpoint> {
    let rest = raw
        .strip_prefix("redis://")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "REDIS_URL must start with redis://"))?;
    let (auth, host_and_path) = match rest.rsplit_once('@') {
        Some((creds, addr)) => (Some(creds), addr),
        None => (None, rest),
    };
    let (user, password) = match auth {
        Some(creds) => match creds.split_once(':') {
            Some((u, p)) => ((!u.is_empty()).then(|| u.to_owned()), (!p.is_empty()).then(|| p.to_owned())),
            None => (None, (!creds.is_empty()).then(|| creds.to_owned())),
        },
        None => (None, None),
    };
    let (host_port, db) = match host_and_path.split_once('/') {
        Some((addr, path)) => (addr, (!path.is_empty()).then(|| path.to_owned())),
        None => (host_and_path, None),
    };
    let (host, port) = match host_port.rsplit_once(':') {
        Some((h, p)) => (
            h.trim_matches(['[', ']']).to_owned(),
            p.parse::<u16>().map_err(|_| io::Error::new(io::ErrorKind::InvalidInput, "invalid Redis port"))?,
        ),
        None => (host_port.trim_matches(['[', ']']).to_owned(), 6379),
    };
    if host.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidInput, "REDIS_URL host is empty"));
    }
    Ok(RedisEndpoint { host, port, user, password, db })
}

fn redis_connect(url: &str) -> io::Result<BufReader<TcpStream>> {
    let ep = parse_redis_url(url)?;
    let addr = (ep.host.as_str(), ep.port)
        .to_socket_addrs()?
        .next()
        .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "could not resolve Redis host"))?;
    let stream = TcpStream::connect_timeout(&addr, REDIS_TIMEOUT)?;
    stream.set_read_timeout(Some(REDIS_TIMEOUT))?;
    stream.set_write_timeout(Some(REDIS_TIMEOUT))?;
    let mut reader = BufReader::new(stream);
    if let Some(password) = &ep.password {
        if let Some(user) = &ep.user {
            redis_cmd(&mut reader, &[b"AUTH", user.as_bytes(), password.as_bytes()])?;
        } else {
            redis_cmd(&mut reader, &[b"AUTH", password.as_bytes()])?;
        }
    }
    if let Some(db) = &ep.db {
        redis_cmd(&mut reader, &[b"SELECT", db.as_bytes()])?;
    }
    Ok(reader)
}

fn redis_set(url: &str, bytes: &[u8]) -> io::Result<()> {
    let mut conn = redis_connect(url)?;
    redis_cmd(&mut conn, &[b"SET", REDIS_KEY.as_bytes(), bytes, b"EX", REDIS_TTL_SEC.as_bytes()])?;
    Ok(())
}

/// In one step, so that rooms saved in the meantime are not removed unread. Needs Redis 6.2.
fn redis_take(url: &str) -> io::Result<Option<Vec<u8>>> {
    redis_cmd(&mut redis_connect(url)?, &[b"GETDEL", REDIS_KEY.as_bytes()])
}

fn redis_cmd(reader: &mut BufReader<TcpStream>, args: &[&[u8]]) -> io::Result<Option<Vec<u8>>> {
    let mut buf = Vec::new();
    let _ = write!(buf, "*{}\r\n", args.len());
    for arg in args {
        let _ = write!(buf, "${}\r\n", arg.len());
        buf.extend_from_slice(arg);
        buf.extend_from_slice(b"\r\n");
    }
    reader.get_mut().write_all(&buf)?;
    reader.get_mut().flush()?;

    let mut line = String::new();
    reader.read_line(&mut line)?;
    let trimmed = line.trim_end_matches(['\r', '\n']);
    let mut chars = trimmed.chars();
    match chars.next() {
        Some('+') | Some(':') => Ok(None),
        Some('-') => Err(io::Error::other(chars.as_str().to_owned())),
        Some('$') => {
            let len: isize = chars
                .as_str()
                .parse()
                .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid Redis bulk length"))?;
            if len < 0 {
                return Ok(None);
            }
            let mut data = vec![0u8; len as usize];
            reader.read_exact(&mut data)?;
            let mut crlf = [0u8; 2];
            reader.read_exact(&mut crlf)?;
            Ok(Some(data))
        }
        _ => Err(io::Error::new(io::ErrorKind::InvalidData, "unexpected Redis reply")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_preserves_playing_room_and_resumes_on_reconnect() {
        let mut game = Game::new("ABC234".to_owned(), Settings::merge(Input::default()), false);
        game.now = 1_000_000;
        game.add_player(Id::new("a"), "Ava".into(), Avatar::Sun, None).ok().unwrap();
        game.add_player(Id::new("b"), "Ben".into(), Avatar::Moon, None).ok().unwrap();
        game.set_ready(Id::new("b"), true).ok().unwrap();
        game.start_round().ok().unwrap();
        settle_for_save(&mut game);
        assert_eq!(game.phase, Phase::Playing);
        let hand_a = game.players[0].hand.clone();
        let hand_b = game.players[1].hand.clone();
        let token_a = game.players[0].token;
        let token_b = game.players[1].token;
        let top = game.discard.last().copied();

        let room_id = Id::new("room12345");
        let bytes = encode_snapshot(game.now, &[(room_id, &game)]);
        let mut restored = decode_snapshot(&bytes, game.now + 2_500).unwrap();
        assert_eq!(restored.len(), 1);
        let (restored_id, mut restored_game) = restored.pop().unwrap();
        assert_eq!(restored_id, room_id);
        assert_eq!(restored_game.code, "ABC234");
        assert_eq!(restored_game.phase, Phase::Playing);
        assert!(restored_game.paused);
        assert_eq!(restored_game.discard.last().copied(), top);
        assert_eq!(restored_game.players[0].hand, hand_a);
        assert_eq!(restored_game.players[1].hand, hand_b);

        // Players auto-reconnect with their resume tokens and the match resumes cleanly.
        assert_eq!(
            restored_game.add_player(Id::new("a2"), "Ava".into(), Avatar::Sun, Some(token_a.as_str())).ok().unwrap(),
            Role::Player
        );
        assert!(restored_game.paused);
        assert_eq!(
            restored_game.add_player(Id::new("b2"), "Ben".into(), Avatar::Moon, Some(token_b.as_str())).ok().unwrap(),
            Role::Player
        );
        assert!(!restored_game.paused);
        assert_eq!(restored_game.players[0].id, Id::new("a2"));
        assert_eq!(restored_game.players[1].id, Id::new("b2"));
        assert_eq!(restored_game.players[0].hand, hand_a);
        assert_eq!(restored_game.players[1].hand, hand_b);
    }

    #[test]
    fn unreadable_rooms_are_reported() {
        let problem = |bytes: &[u8]| decode(bytes, 0).err().map(|error| error.to_string());
        let good = encode_snapshot(0, &[]);
        assert_eq!(problem(&good), None);
        assert_eq!(problem(&good[..9]).unwrap(), "saved rooms are damaged (9 bytes)");
        assert_eq!(problem(b"nonsense").unwrap(), "saved rooms are damaged (8 bytes)");
        let mut newer = good;
        newer[4] = 2;
        assert_eq!(problem(&newer).unwrap(), "saved rooms have version 2 instead of 1");
    }

    #[test]
    fn parse_redis_url_handles_auth_port_and_db() {
        let simple = parse_redis_url("redis://redis:6379").unwrap();
        assert_eq!(
            (simple.host.as_str(), simple.port, simple.user, simple.password, simple.db),
            ("redis", 6379, None, None, None)
        );

        let full = parse_redis_url("redis://default:secret@10.0.0.5:6380/2").unwrap();
        assert_eq!(full.host, "10.0.0.5");
        assert_eq!(full.port, 6380);
        assert_eq!(full.user.as_deref(), Some("default"));
        assert_eq!(full.password.as_deref(), Some("secret"));
        assert_eq!(full.db.as_deref(), Some("2"));

        let pass_only = parse_redis_url("redis://:pw@cache.internal").unwrap();
        assert_eq!(pass_only.host, "cache.internal");
        assert_eq!(pass_only.port, 6379);
        assert_eq!(pass_only.user, None);
        assert_eq!(pass_only.password.as_deref(), Some("pw"));
    }
}
