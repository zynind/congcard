//! Keeps saved rooms for the next server, in Redis (`REDIS_URL`) or in local files (`STATE_FILE`).
//!
//! A server cannot rely on being told before it ends, so it saves its rooms all the time, under an id of its own,
//! and shows that it is alive. The next server takes the rooms of those that no longer are.

use crate::config::Config;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::path::Path;
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

const ROOMS_KEY: &str = "congcard:rooms:v1:";
const ALIVE_KEY: &str = "congcard:alive:v1:";
const ROOMS_TTL_SEC: &str = "300";
const REDIS_TIMEOUT: Duration = Duration::from_secs(2);
/// A server that has not shown itself for this long has ended.
const ALIVE_MS: u64 = 3_000;
const EVERY: Duration = Duration::from_secs(1);
/// A host may start the new server first and end the old one minutes later.
const WATCH_FOR: Duration = Duration::from_secs(300);

#[derive(Clone)]
enum Place {
    Redis(String),
    /// Every server adds its id to this path.
    File(String),
}

#[derive(Clone)]
pub struct Store {
    place: Place,
    id: String,
}

impl Store {
    pub fn of(config: &Config, id: &str) -> Option<Self> {
        let redis = config.redis_url.clone().map(Place::Redis);
        let place = redis.or_else(|| config.state_file.clone().map(Place::File))?;
        Some(Self { place, id: id.to_owned() })
    }

    /// Shows that this server is alive before its rooms appear, so that nobody takes them.
    fn put(&self, rooms: &[u8]) -> io::Result<()> {
        self.show_alive()?;
        match &self.place {
            Place::Redis(url) => {
                let key = format!("{ROOMS_KEY}{}", self.id);
                redis(url, &[b"SET", key.as_bytes(), rooms, b"EX", ROOMS_TTL_SEC.as_bytes()]).map(drop)
            }
            Place::File(path) => {
                let path = format!("{path}.{}", self.id);
                let tmp = format!("{path}.tmp");
                fs::write(&tmp, rooms)?;
                fs::rename(&tmp, path)
            }
        }
    }

    fn show_alive(&self) -> io::Result<()> {
        match &self.place {
            Place::Redis(url) => {
                let key = format!("{ALIVE_KEY}{}", self.id);
                redis(url, &[b"SET", key.as_bytes(), b"1", b"PX", ALIVE_MS.to_string().as_bytes()]).map(drop)
            }
            Place::File(path) => fs::write(format!("{path}.{}.alive", self.id), b"1"),
        }
    }

    /// Keeps the saved rooms, and tells whether they are still there.
    fn keep(&self) -> io::Result<bool> {
        self.show_alive()?;
        match &self.place {
            Place::Redis(url) => {
                let key = format!("{ROOMS_KEY}{}", self.id);
                let reply = redis(url, &[b"EXPIRE", key.as_bytes(), ROOMS_TTL_SEC.as_bytes()])?;
                Ok(matches!(reply, Reply::Number(1)))
            }
            Place::File(path) => fs::exists(format!("{path}.{}", self.id)),
        }
    }

    fn clear(&self) -> io::Result<()> {
        match &self.place {
            Place::Redis(url) => {
                let (rooms, alive) = (format!("{ROOMS_KEY}{}", self.id), format!("{ALIVE_KEY}{}", self.id));
                redis(url, &[b"DEL", rooms.as_bytes(), alive.as_bytes()]).map(drop)
            }
            Place::File(path) => {
                remove(&format!("{path}.{}", self.id))?;
                remove(&format!("{path}.{}.alive", self.id))
            }
        }
    }

    /// Leaves the rooms to the next server, which may take them at once.
    pub fn leave(&self, rooms: Option<&[u8]>) -> io::Result<()> {
        let Some(rooms) = rooms else { return self.clear() };
        self.put(rooms)?;
        match &self.place {
            Place::Redis(url) => redis(url, &[b"DEL", format!("{ALIVE_KEY}{}", self.id).as_bytes()]).map(drop),
            Place::File(path) => remove(&format!("{path}.{}.alive", self.id)),
        }
    }

    /// Takes the rooms of all servers that have ended. Only one server gets them.
    pub fn take_abandoned(&self) -> io::Result<Vec<Vec<u8>>> {
        let mut taken = Vec::new();
        match &self.place {
            Place::Redis(url) => {
                let Reply::List(keys) = redis(url, &[b"KEYS", format!("{ROOMS_KEY}*").as_bytes()])? else {
                    return Ok(taken);
                };
                for key in keys {
                    let Reply::Text(key) = key else { continue };
                    let id = String::from_utf8_lossy(&key[ROOMS_KEY.len().min(key.len())..]).into_owned();
                    let is_alive = || redis(url, &[b"EXISTS", format!("{ALIVE_KEY}{id}").as_bytes()]);
                    if id == self.id || !matches!(is_alive()?, Reply::Number(0)) {
                        continue;
                    }
                    // In one step, so that two servers cannot both get them. Needs Redis 6.2.
                    if let Reply::Text(rooms) = redis(url, &[b"GETDEL", &key])? {
                        taken.push(rooms);
                    }
                }
            }
            Place::File(path) => {
                let path = Path::new(path);
                let folder = path.parent().filter(|folder| !folder.as_os_str().is_empty()).unwrap_or(Path::new("."));
                let prefix = format!("{}.", path.file_name().unwrap_or_default().to_string_lossy());
                for entry in fs::read_dir(folder)? {
                    let name = entry?.file_name().to_string_lossy().into_owned();
                    let Some(id) = name.strip_prefix(&prefix).filter(|id| !id.contains('.') && *id != self.id) else {
                        continue;
                    };
                    let file = |ending: &str| folder.join(format!("{prefix}{id}{ending}"));
                    let shown = fs::metadata(file(".alive")).and_then(|data| data.modified());
                    if shown.is_ok_and(|time| time.elapsed().is_ok_and(|age| age < Duration::from_millis(ALIVE_MS))) {
                        continue;
                    }
                    // Another server that was faster has moved it away.
                    if fs::rename(file(""), file(".taken")).is_ok() {
                        let rooms = fs::read(file(".taken"));
                        let _ = fs::remove_file(file(".taken"));
                        let _ = fs::remove_file(file(".alive"));
                        taken.push(rooms?);
                    }
                }
            }
        }
        Ok(taken)
    }
}

fn remove(path: &str) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

/// Does the work with the store on a thread of its own, because the games must not wait for it.
pub struct Keeper {
    orders: Sender<Option<Vec<u8>>>,
    found: Receiver<io::Result<Vec<u8>>>,
    thread: JoinHandle<()>,
}

struct Worker {
    store: Store,
    found: Sender<io::Result<Vec<u8>>>,
    waker: mio::Waker,
    started: Instant,
    rooms: Option<Vec<u8>>,
    is_written: bool,
}

impl Keeper {
    pub fn start(store: Store, waker: mio::Waker) -> io::Result<Self> {
        let (orders, inbox) = channel();
        let (send, found) = channel();
        let mut worker = Worker { store, found: send, waker, started: Instant::now(), rooms: None, is_written: true };
        let thread = thread::Builder::new().spawn(move || worker.run(&inbox))?;
        Ok(Self { orders, found, thread })
    }

    /// The rooms as they are now, or nothing when there are none.
    pub fn save(&self, rooms: Option<Vec<u8>>) {
        let _ = self.orders.send(rooms);
    }

    /// Rooms of a server that has ended, or a problem with the store.
    pub fn next(&self) -> Option<io::Result<Vec<u8>>> {
        self.found.try_recv().ok()
    }

    /// Ends the thread and returns what it has already taken.
    pub fn finish(self) -> Vec<io::Result<Vec<u8>>> {
        drop(self.orders);
        let _ = self.thread.join();
        self.found.try_iter().collect()
    }
}

impl Worker {
    fn run(&mut self, inbox: &Receiver<Option<Vec<u8>>>) {
        let mut next = Instant::now() + EVERY;
        let mut last_error = String::new();
        loop {
            let is_due = match inbox.recv_timeout(next.saturating_duration_since(Instant::now())) {
                Ok(rooms) => {
                    self.rooms = rooms;
                    self.is_written = false;
                    // Only the latest rooms count when the store is slow.
                    for rooms in inbox.try_iter() {
                        self.rooms = rooms;
                    }
                    Instant::now() >= next
                }
                Err(RecvTimeoutError::Timeout) => true,
                Err(RecvTimeoutError::Disconnected) => return,
            };
            if is_due {
                next = Instant::now() + EVERY;
            }
            let error = self.work(is_due).err().map(|error| error.to_string()).unwrap_or_default();
            // The same trouble is reported once, not every second.
            if !error.is_empty() && error != last_error {
                self.report(Err(io::Error::other(error.clone())));
            }
            last_error = error;
        }
    }

    fn report(&self, found: io::Result<Vec<u8>>) {
        let _ = self.found.send(found);
        let _ = self.waker.wake();
    }

    fn work(&mut self, is_due: bool) -> io::Result<()> {
        if !self.is_written {
            match &self.rooms {
                Some(rooms) => self.store.put(rooms)?,
                None => self.store.clear()?,
            }
            self.is_written = true;
        } else if is_due && self.rooms.is_some() {
            self.is_written = self.store.keep()?;
        }
        if is_due && self.started.elapsed() < WATCH_FOR {
            for rooms in self.store.take_abandoned()? {
                self.report(Ok(rooms));
            }
        }
        Ok(())
    }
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
        // Redis numbers its databases. Some hosts put a name here, as in the addresses of other databases.
        Some((addr, path)) => (addr, path.parse::<u32>().is_ok().then(|| path.to_owned())),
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

enum Reply {
    Nothing,
    Number(i64),
    Text(Vec<u8>),
    List(Vec<Reply>),
}

fn redis(url: &str, args: &[&[u8]]) -> io::Result<Reply> {
    redis_cmd(&mut redis_connect(url)?, args)
}

fn redis_cmd(reader: &mut BufReader<TcpStream>, args: &[&[u8]]) -> io::Result<Reply> {
    let mut buf = Vec::new();
    let _ = write!(buf, "*{}\r\n", args.len());
    for arg in args {
        let _ = write!(buf, "${}\r\n", arg.len());
        buf.extend_from_slice(arg);
        buf.extend_from_slice(b"\r\n");
    }
    reader.get_mut().write_all(&buf)?;
    read_reply(reader)
}

fn read_reply(reader: &mut impl BufRead) -> io::Result<Reply> {
    let invalid = || io::Error::new(io::ErrorKind::InvalidData, "unexpected Redis reply");
    let mut line = String::new();
    reader.read_line(&mut line)?;
    let line = line.trim_end_matches(['\r', '\n']);
    let (kind, rest) = line.split_at_checked(1).ok_or_else(invalid)?;
    let number = || rest.parse::<i64>().map_err(|_| invalid());
    match kind {
        "+" => Ok(Reply::Nothing),
        "-" => Err(io::Error::other(rest.to_owned())),
        ":" => Ok(Reply::Number(number()?)),
        "$" => {
            let Ok(size) = usize::try_from(number()?) else { return Ok(Reply::Nothing) };
            let mut data = vec![0; size + 2];
            reader.read_exact(&mut data)?;
            data.truncate(size);
            Ok(Reply::Text(data))
        }
        "*" => (0..number()?).map(|_| read_reply(reader)).collect::<io::Result<_>>().map(Reply::List),
        _ => Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

        assert_eq!(parse_redis_url("redis://user:pw@redis:6379/app").unwrap().db, None);

        let pass_only = parse_redis_url("redis://:pw@cache.internal").unwrap();
        assert_eq!(pass_only.host, "cache.internal");
        assert_eq!(pass_only.port, 6379);
        assert_eq!(pass_only.user, None);
        assert_eq!(pass_only.password.as_deref(), Some("pw"));
    }
}
