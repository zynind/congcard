//! Keeps saved rooms between two servers, in a local file (`STATE_FILE`) or in Redis (`REDIS_URL`).

use crate::config::Config;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{TcpStream, ToSocketAddrs};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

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

    pub fn put(&self, bytes: &[u8]) -> io::Result<()> {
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
